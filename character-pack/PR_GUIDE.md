# Al Azif (アル・アジフ / 艾尔) Character Pack — 贡献与 PR 清单

本角色包已严格按照上游仓库 [`Misakago/langcore-live2d-studio`](https://github.com/Misakago/langcore-live2d-studio) 的最新 `src/characters/types.ts`、`src/characters/registry.ts`、`src/characters/parseRig.ts` 及 `src/engine/webglRenderer.ts` 的 `PartRole` 命名规则构建与校验。

## 文件清单（可直接复制到上游 Fork 仓库）

- `src/characters/al-azif/pack.json`（`schema: 1`，含完整 `zh-CN` / `zh-TW` / `en` / `ja` / `ko` 五语言文案、头像配置、刘海额头投影参数与 `CC-BY-NC-ND-4.0` 协议声明）
- `public/characters/al-azif/avatar.png`（`256×256` 角色胶囊头像）
- `public/characters/al-azif/rig.json`（`schema: 2` 显式像素锚点、48 拆件、`bust` 配置）
- `public/characters/al-azif/parts/*.png`（48 张像素级对齐 RGBA 拆件图，均映射至上游引擎原生 `PartRole`：`ribbon_back_R/L`、`butterfly_R/L`、`arm_R_ribbon/arm_L_ribbon`、`bow_head_R/L`、`back_hair`、`skirt_pleated`、`jacket_torso`、7 层翡翠果冻眼 + 星星眼、6 层 AIUEO 口腔等，无需改动引擎代码即可开箱联动）

## 提交流程（严格遵守仓库规则）

1. **先开 Issue（Feature request 或 Character remake）**：
   - 标题建议：`[Character Pack] Add Al Azif (アル・アジフ / 艾尔) — 48-part NB3 Live2D Character Pack`
   - 说明包含：角色来源（Demonbane / 斩魔大圣 Al Azif）、48 层拆件与物理亮点（双层锯齿花边裙、三段红飘带、浮空翼板）、5 语言支持及 Playwright 桌面/移动端 0 报错验证结果。
2. **等待维护者回复允许后，再从个人 Fork 新建分支开 PR**：
   - 切勿直接推送 `main`。
   - 新建分支如 `feat/character-al-azif`，将上述 `src/characters/al-azif/` 与 `public/characters/al-azif/` 提交至该分支。
   - **PR 正文必须包含**：`Fixes #<Issue编号>`。
3. **合并效果**：PR 合并后，艾尔（`アル・アジフ` / `Al Azif`）将由 `src/characters/registry.ts` 自动通过 `import.meta.glob('./*/pack.json')` 发现并出现在 Studio 顶栏角色胶囊中。
