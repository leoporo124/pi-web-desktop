# 软件更新源

默认地址：`https://raw.githubusercontent.com/leoporo124/pi-web-desktop/main/updates`

发布顺序：构建并核验安装包 → 上传对应版本的 Release（只附安装包）→ 将 `dist/github-latest.yml` 复制为本目录的 `latest.yml` 并提交。不要提前更新元数据，以免客户端获取尚未上传的版本。

在 Actions 中手动运行 **Publish verified Windows installer**，填写成功的标签构建编号和更新说明，即可依次完成发布、公开下载校验及更新源同步。如果发行版已经发布，重试会先核对现有安装包，不会覆盖附件。

客户端使用完整安装包和 SHA-512 校验，不依赖 blockmap。旧仓库地址已停止使用，请从新仓库的 Releases 下载新版；0.1.16 起会采用新地址，用户自定义的更新源不受影响。
