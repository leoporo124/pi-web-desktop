# Pi Web Desktop

Pi Web 的 Windows 桌面客户端，提供内嵌工作台、托盘、系统通知、日志、备份和更新管理。

## 下载与使用

从 [Releases 下载最新版](https://github.com/leoporo124/pi-web-desktop/releases/latest) 的 Windows 安装包，支持 Windows 10/11 x64。

1. 安装并打开软件，在「概览 → 部署服务」完成首次联网部署。
2. 进入「工作台」配置模型并开始使用。
3. 关闭窗口默认收起到托盘；完全退出请使用托盘菜单。

运行环境独立下载，不需要安装系统 Node.js，也不修改 PATH。默认安装到当前账户，选择「所有用户」时申请管理员权限；日常运行无需提权。

## 功能

- 直接使用 Pi Web 原工作台，支持在软件内或默认浏览器中打开。
- 后台任务完成或等待输入时可显示 Windows 通知，设置中只有一个通知开关。
- 浏览器访问密码可留空；填写后使用原生登录，密码由 Windows DPAPI 加密保存。
- 网络代理留空跟随 Windows 系统代理，填写 HTTP/HTTPS 地址则优先使用自定义代理；系统未设置代理时直接连接。适用于 Node/Git 下载、npm 安装、软件更新和遵循代理环境变量的后台请求，不修改系统或全局 Git 配置。
- Pi Web 的后台服务和运行包安装使用内置 Node.js；内嵌终端优先使用系统 Node.js/npm，系统未安装时才回退到内置 Node.js。软件不会修改 Windows PATH 或用户 `.npmrc`。
- 支持日志、数据备份与还原，以及运行环境更新和失败回滚。

数据默认存放在 `%APPDATA%\Pi Web\data`，卸载保留数据。备份可能包含模型密钥，请妥善保存。软件更新默认连接本仓库，在设置中检查、下载并确认安装；Pi Web 运行环境独立更新。

升级、修复和还原新建的自动快照只保留两份，优先保留这次操作所需的快照。手动快照和无法识别来源的旧快照不受影响。启动时先完成恢复检查，再清理能确认已废弃的旧运行包和超过一天的临时目录；不会清理共享 npm 缓存。

## 开发

构建需要 Node.js 24.22.3+ 和 npm，在 Windows 上执行：

```powershell
npm ci
npm --prefix frontend ci
npm test
npm run check
npm start
npm run dist
```

安装包输出到 `dist/`。测试说明见 [docs/TESTING.md](docs/TESTING.md)。

## 来源与许可

基于 [Pi Web](https://github.com/agegr/pi-web)，管理界面改编自 [DeepSeek Harness for fnOS](https://github.com/yuexps/deepseek.harness.fnos)。本项目是独立桌面封装。
