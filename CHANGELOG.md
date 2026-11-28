# 更新日志

## 1.0.0 — 2026-11-28

首个公开版本。

**宿主插件（DSH 侧）**

- 本机 WebSocket 桥，端口 `48620-48630` 自动顺延，端口信息写 `%LOCALAPPDATA%\DSH\bridge.json`
- 6 位配对码（5 分钟）换 32 字节 token，`timingSafeEqual` 校验，错码每分钟限流 6 次
- 总开关与「允许执行点击与输入」两级开关；暂停后仍可读页面
- 站点黑名单（银行 / 支付 / 浏览器内部页 / 本机管理后台）
- 单工具 `browser`，24 个 action：`status pair tabs open attach detach close activate snapshot
  click fill type press scroll wait screenshot navigate back forward reload evaluate stop`
- 设置页「浏览器操控」面板：状态、开关、配对码、安装引导、受控标签页、已安装浏览器、审计日志
- 审计环形 200 条落 `audit.log`；截图落 `screenshots/`
- 可移除「已安装浏览器」记录（`POST /forget`）

**浏览器扩展（MV3）**

- Chrome / Edge / QQ 浏览器，无需商店，手动加载 `extension/` 目录
- 快照给元素打一次性 `data-dsh-ref`，返回缩进文本树；点击前 `elementFromPoint` 命中检测
- 填表用原生 setter + `input`/`change`，兼容 React/Vue 受控组件
- `press Enter` 在非表单输入框里自动找邻近的「搜索 / Search / 提交」按钮兜底
- 操作前 600ms 绿色描边提示；受控标签页打 `DSH` 分组与 `●` 角标
- 三处停止入口：设置页总开关、弹窗「紧急停止」、`Ctrl+Shift+.`
- 扩展弹窗与设置页统一鲸鱼娘蓝白配色，文案走 `_locales`（zh_CN / en）

**测试**

- 30 项协议测试（假扩展）
- 16 项真实 Edge 端到端测试（CDP 装载扩展 → 配对 → 快照 → 填表 → 点击 → 截图）
