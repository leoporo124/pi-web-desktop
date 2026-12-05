# 测试

常规检查：

```powershell
npm test
npm run check
npm run build:ui
node scripts/smoke-headless-ui.cjs
```

代理回归可单独运行 `node --test tests/proxy.test.cjs`。测试仅使用随机回环端口、模拟系统代理解析结果和独立子进程，不读取或修改 Windows 系统代理，不启动 Electron，不访问日常 Pi Web 数据。覆盖留空跟随系统、自定义优先、清空恢复、HTTP/CONNECT、按目标分流、代理地址变化、鉴权、下载校验及任务保护。

实现说明：Electron 页面与更新会话使用原生系统代理；Node/Git 下载、npm 与遵循代理环境变量的后台请求通过带随机凭据的本地转发端口，逐目标调用 Chromium `resolveProxy`。系统未配置代理时遵循 `DIRECT`；解析失败或代理连接失败不会自动绕过代理。后台转发目前使用解析结果中的首选代理，不实现多代理故障切换或 Windows 集成代理认证；HTTPS 按 CONNECT 的主机与端口解析规则，不解密流量，也无法按加密路径分流。Git SSH 和忽略环境代理的第三方工具不在覆盖范围内。

`npm run smoke` 会联网下载独立运行环境。保留的 Electron UI 回归脚本应使用独立的 Pi Web Test 构建及测试 profile，不得指向日常安装或访问真实模型密钥；共享同一数据目录的测试必须串行执行。

历史排障脚本、七个已停用的安装/升级/冷启动通知/桌面点击入口，以及依赖这些入口的旧通知自动化和孤立辅助脚本已删除；构建、更新下载验证、有效 UI 回归和通知单测保留。

安装、卸载、进程清理、任务栏及 Windows 鼠标/键盘自动化的操作授权仍暂停。不得关闭、重启或修改 UU 远程及其关联进程，也不得关闭或覆盖日常 Pi Web。重建相关测试前，须先获得用户明确授权，并在隔离 Windows 环境核对可执行路径、创建时间和窗口实时归属，不能仅靠 PID、父 PID、进程名称或缓存窗口句柄操作。

`scripts/verify-package.cjs` 可核对当前 `dist/win-unpacked/resources/app.asar` 与源码、前端构建产物及发布元数据的一致性，不会启动或安装程序。

`scripts/smoke-headless-ui.cjs` 仅运行独立无头浏览器，通过模拟 IPC 检查明暗主题日志筛选和软件更新各状态；不会启动 Electron、访问日常数据或操作 Windows 桌面。首次运行需执行 `npx playwright install chromium --only-shell` 下载测试浏览器。

对应版本发布并更新线上元数据后，可运行 `node scripts/verify-release-download.cjs`：使用实际 electron-updater、独立临时缓存及 Node HTTPS 请求，从公开源检查版本、下载完整安装包并校验；不启动 Electron，不执行安装。此项不等同于安装替换验收。
