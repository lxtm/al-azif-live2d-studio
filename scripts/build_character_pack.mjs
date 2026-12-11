import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { PNG } from 'pngjs';

const require = createRequire(import.meta.url);
const sharp = require(process.env.SHARP_PATH || 'sharp');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC_RIG_PATH = path.join(ROOT, 'public/model/rig.json');
const SRC_PARTS_DIR = path.join(ROOT, 'public/model/parts');

const TARGET_ROOTS = [
  path.join(ROOT, 'character-pack'),
  ...(process.env.EXTRA_PACK_TARGET ? [process.env.EXTRA_PACK_TARGET] : []),
];

const PACK_ID = 'al-azif';

// Map standalone part IDs -> exact upstream Misakago/langcore-live2d-studio PartRole IDs
// so zero engine code edits are needed when dropped into upstream!
const UPSTREAM_ID_MAP = {
  hair_ribbon_back_R: 'ribbon_back_R',
  hair_ribbon_back_L: 'ribbon_back_L',
  wing_R: 'butterfly_R',
  wing_L: 'butterfly_L',
  wrist_ribbon_R: 'arm_R_ribbon',
  wrist_ribbon_L: 'arm_L_ribbon',
  hair_ribbon_bow_R: 'bow_head_R',
  hair_ribbon_bow_L: 'bow_head_L',
};

const srcManifest = JSON.parse(fs.readFileSync(SRC_RIG_PATH, 'utf8'));
const W = srcManifest.canvasWidth;
const H = srcManifest.canvasHeight;

// 1. Build silky 256x256 square portrait avatar.png by compositing native 2x transparent parts directly
//    over a soft luminous lavender-white studio gradient and Lanczos3-downsampling (zero keying artifacts!)
async function buildPortraitAvatar() {
  const SCALE = 2;
  const cropX = 242 * SCALE;
  const cropY = 46 * SCALE;
  const cropS = 380 * SCALE;
  const canvas = new PNG({ width: cropS, height: cropS });

  // Soft luminous lavender-white studio backdrop
  for (let y = 0; y < cropS; y++) {
    const grad = y / cropS;
    const br = Math.round(238 - grad * 12);
    const bg = Math.round(236 - grad * 10);
    const bb = Math.round(248 - grad * 6);
    for (let x = 0; x < cropS; x++) {
      const i = (y * cropS + x) * 4;
      canvas.data[i] = br;
      canvas.data[i + 1] = bg;
      canvas.data[i + 2] = bb;
      canvas.data[i + 3] = 255;
    }
  }

  const neutralIds = [
    'back_hair', 'hair_ribbon_back_R', 'hair_ribbon_back_L',
    'arm_R', 'arm_L', 'body_inner', 'neck_shadow', 'jacket_torso',
    'ear_R', 'ear_L', 'face_base', 'nose',
    'eye_R_sclera', 'eye_L_sclera', 'eye_R_iris', 'eye_L_iris',
    'eye_R_highlight_sub', 'eye_L_highlight_sub', 'eye_R_highlight_main', 'eye_L_highlight_main',
    'eye_R_lashes_lower', 'eye_L_lashes_lower', 'eye_R_lashes_upper', 'eye_L_lashes_upper',
    'eye_R_crease', 'eye_L_crease', 'mouth_closed', 'brow_R', 'brow_L',
    'hair_ribbon_bow_R', 'hair_ribbon_bow_L', 'hair_side_R', 'hair_side_L', 'hair_bangs',
  ];

  const compositePart = (id, opacity = 1) => {
    const p = srcManifest.parts.find((x) => x.id === id);
    if (!p) return;
    const img = PNG.sync.read(fs.readFileSync(path.join(SRC_PARTS_DIR, `${id}.png`)));
    const ox = p.bounds.x * SCALE - cropX;
    const oy = p.bounds.y * SCALE - cropY;
    for (let y = 0; y < img.height; y++) {
      const ty = oy + y;
      if (ty < 0 || ty >= cropS) continue;
      for (let x = 0; x < img.width; x++) {
        const tx = ox + x;
        if (tx < 0 || tx >= cropS) continue;
        const si = (y * img.width + x) * 4;
        const sa = (img.data[si + 3] / 255) * opacity;
        if (sa <= 0.001) continue;
        const di = (ty * cropS + tx) * 4;
        canvas.data[di] = Math.round(img.data[si] * sa + canvas.data[di] * (1 - sa));
        canvas.data[di + 1] = Math.round(img.data[si + 1] * sa + canvas.data[di + 1] * (1 - sa));
        canvas.data[di + 2] = Math.round(img.data[si + 2] * sa + canvas.data[di + 2] * (1 - sa));
      }
    }
  };

  for (const id of neutralIds) compositePart(id, 1);
  compositePart('brow_R', 0.68);
  compositePart('brow_L', 0.68);

  return sharp(PNG.sync.write(canvas))
    .resize(256, 256, { kernel: 'lanczos3' })
    .png()
    .toBuffer();
}

const avatarBuf = await buildPortraitAvatar();

// 2. Build upstream schema-2 rig.json (explicit canvas pixel pivots + bust config + upstream PartRole IDs!)
const upstreamParts = srcManifest.parts.map((p) => {
  const newId = UPSTREAM_ID_MAP[p.id] ?? p.id;
  const newClipBy = p.clipBy ? (UPSTREAM_ID_MAP[p.clipBy] ?? p.clipBy) : undefined;
  const out = {
    id: newId,
    name: p.name,
    nameZh: p.nameZh,
    group: p.group,
    zIndex: p.zIndex,
    pivot: [
      Number((p.pivot[0] * W).toFixed(1)),
      Number((p.pivot[1] * H).toFixed(1)),
    ],
    meshCols: p.meshCols,
    meshRows: p.meshRows,
    src: `./characters/${PACK_ID}/parts/${newId}.png`,
    bounds: p.bounds,
    visible: p.visible !== false,
    opacity: p.opacity ?? 1,
  };
  if (newClipBy) out.clipBy = newClipBy;
  return out;
});

const upstreamRig = {
  schema: 2,
  modelName: 'al-azif-demonbane-nb3-live2d',
  version: '5.0.0-nb3-transparent-first-ed-al-azif',
  canvasWidth: W,
  canvasHeight: H,
  headPivot: [
    Number((srcManifest.headPivot[0] * W).toFixed(1)),
    Number((srcManifest.headPivot[1] * H).toFixed(1)),
  ],
  neckPivot: [
    Number((srcManifest.neckPivot[0] * W).toFixed(1)),
    Number((srcManifest.neckPivot[1] * H).toFixed(1)),
  ],
  eyeLCenter: [
    Number((srcManifest.eyeLCenter[0] * W).toFixed(1)),
    Number((srcManifest.eyeLCenter[1] * H).toFixed(1)),
  ],
  eyeRCenter: [
    Number((srcManifest.eyeRCenter[0] * W).toFixed(1)),
    Number((srcManifest.eyeRCenter[1] * H).toFixed(1)),
  ],
  mouthCenter: [
    Number((srcManifest.mouthCenter[0] * W).toFixed(1)),
    Number((srcManifest.mouthCenter[1] * H).toFixed(1)),
  ],
  bust: {
    left: [474, 520],
    right: [389, 520],
    radius: [44, 46],
    amount: 0.48,
  },
  parts: upstreamParts,
};

// 3. Build upstream schema-1 pack.json with full 5-locale i18n (zh-CN / zh-TW / en / ja / ko)
const packJson = {
  schema: 1,
  id: PACK_ID,
  order: 2,
  accent: '#C8102E',
  assetBase: `./characters/${PACK_ID}`,
  rig: 'rig.json',
  avatar: {
    candidates: ['avatar.png', 'parts/face_base.png'],
    badgeStyle: 'portrait',
  },
  render: {
    bangsShadow: {
      alpha: 0.14,
      offsetY: 8.5,
    },
  },
  license: 'CC-BY-NC-ND-4.0',
  i18n: {
    'zh-CN': {
      name: '艾尔',
      studioTitle: 'アル・アジフ',
      tagline: '魔导书少女 · 47 件花边连衣短裙与红飘带精模',
      featureHint: '浮空魔导翼板、一体化三层荷叶边连衣短裙与三段红色丝带联动',
      keywords: '艾尔 艾尔阿吉芙 斩魔大圣 demonbane al azif アル・アジフ 红飘带 花边 连衣短裙 魔导书 换角色 switch character',
    },
    'zh-TW': {
      name: '艾爾',
      studioTitle: 'アル・アジフ',
      tagline: '魔導書少女 · 47 件花邊連衣短裙與紅飄帶精模',
      featureHint: '浮空魔導翼板、一體化三層荷葉邊連衣短裙與三段紅色絲帶聯動',
      keywords: '艾爾 艾爾阿吉芙 斬魔大聖 demonbane al azif アル・アジフ 紅飄帶 花邊 連衣短裙 魔導書 換角色 switch character',
    },
    en: {
      name: 'Al Azif',
      studioTitle: 'アル・アジフ',
      tagline: 'Necronomicon Grimoire · 47 Frill Dress & Ribbon Parts',
      featureHint: 'Floating mechanical wings, one-piece tiered ruffled mini-dress & flowing crimson ribbons',
      keywords: 'al azif demonbane necronomicon grimoire ribbons frills mini dress wings lavender emerald switch character',
    },
    ja: {
      name: 'アル・アジフ',
      studioTitle: 'アル・アジフ',
      tagline: '魔導書少女 · 47パーツ（フリルワンピース＆赤リボン）',
      featureHint: '浮遊翼ユニット・一体型三段フリルワンピース・三段揺れ赤リボン連動',
      keywords: 'アル・アジフ アルアジフ デモンベイン demonbane al azif 赤リボン フリル ワンピース キャラ切替',
    },
    ko: {
      name: '알 아지프',
      studioTitle: 'アル・アジフ',
      tagline: '마도서 소녀 · 47파츠 (프릴 원피스 & 붉은 리본)',
      featureHint: '부유 마도 날개, 일체형 3단 프릴 원피스 및 3단 붉은 리본 물리 연동',
      keywords: '알 아지프 데몬베인 demonbane al azif 붉은 리본 프릴 원피스 캐릭터 전환',
    },
  },
};

// 4. Write complete character pack to target root(s)
for (const targetRoot of TARGET_ROOTS) {
  const srcCharDir = path.join(targetRoot, 'src/characters', PACK_ID);
  const pubCharDir = path.join(targetRoot, 'public/characters', PACK_ID);
  const pubPartsDir = path.join(pubCharDir, 'parts');

  fs.mkdirSync(srcCharDir, { recursive: true });
  fs.mkdirSync(pubPartsDir, { recursive: true });

  // Clean old parts
  for (const f of fs.readdirSync(pubPartsDir)) {
    if (f.endsWith('.png')) fs.unlinkSync(path.join(pubPartsDir, f));
  }

  fs.writeFileSync(path.join(srcCharDir, 'pack.json'), JSON.stringify(packJson, null, 2) + '\n');
  fs.writeFileSync(path.join(pubCharDir, 'avatar.png'), avatarBuf);
  fs.writeFileSync(path.join(pubCharDir, 'rig.json'), JSON.stringify(upstreamRig, null, 2) + '\n');

  for (const origPart of srcManifest.parts) {
    const newId = UPSTREAM_ID_MAP[origPart.id] ?? origPart.id;
    fs.copyFileSync(
      path.join(SRC_PARTS_DIR, `${origPart.id}.png`),
      path.join(pubPartsDir, `${newId}.png`)
    );
  }

  // Strict verification: confirm every part PNG + avatar.png exists
  const missing = [];
  if (!fs.existsSync(path.join(pubCharDir, 'avatar.png'))) missing.push('avatar.png');
  for (const p of upstreamRig.parts) {
    const pngPath = path.join(pubPartsDir, `${p.id}.png`);
    if (!fs.existsSync(pngPath)) missing.push(p.id);
  }
  if (missing.length > 0) {
    throw new Error(`Missing assets in ${targetRoot}: ${missing.join(', ')}`);
  }
  console.log(`Packaged & verified ${upstreamRig.parts.length} parts + avatar.png + pack.json -> ${targetRoot}`);
}
