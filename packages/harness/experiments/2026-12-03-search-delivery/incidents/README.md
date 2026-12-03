# 实验环境事件

2026 年 12 月 3 日，本机 APFS 初始可用空间为 2.3 GiB。为新增的 Verified 实例拉取官方镜像后，实测剩余约 155 MiB。Docker Desktop 开始返回容器元数据库写入和已有镜像读取的 I/O 错误。Requests-2931 的公开测试自身打印通过，而容器回收返回错误。Requests-1921 的参考补丁遇到测试进程的 I/O 错误，该次官方分数无效。已中止剩余镜像下载，将该环境生成的 Flask 首次配对和公开测试预检归为事故记录。[Docker 事故数据](docker-io)

在单独创建的本机 Colima 虚拟机内运行后续 SWE 评分。该虚拟机使用 RAM 支持的临时 APFS 卷、独立 Docker 套接字和逐题轮换的官方 x86_64 镜像。模型继续使用同一 llama.cpp 服务。Aider 的公开测试和最终判分使用项目已有的 macOS 隔离判分程序以及原题的固定测试文件。切换前已在 Docker 中验证 Aider 起始文件产生 6 项失败，在本机隔离判分程序中复现 7/13，参考实现 13/13。

Aider 的第一次完整重复与临时虚拟机启动及 SDK 测试重叠。该次单人与双助手的四个试次整体移出主表，逐次保留。主矩阵为这四个位置重新运行模型。一次 CLI 硬超时后，原推理槽仍在收尾。下一次试次在清缓存之前被拒绝，未向模型发送请求。驱动随后在试次计时之外等待两个槽都空闲。[虚拟机启动期间的四次记录](vm-startup)

随后，系统卷在创建 Aider 试次的原始回执目录时明确返回 `ENOSPC`。另一次 CLI 退出时 SQLite 中仅有 `model.started`，没有终态，单凭这条记录无法确定退出原因。使用该系统卷作为结果目录的 Aider 试次全部转入事故目录，包含已正常退出、达到时限和上述不完整退出。正式运行从头使用同一个临时 APFS 卷存放工作区、SQLite 和实验回执。[此前已写完的逐次记录](system-volume)

经授权清理了当前用户的 uv 下载缓存。uv 报告删除 57,814 个文件、共 3.0 GiB。系统卷的可用空间同时受其他进程影响。正式实验的输入、模型、计时预算及预先选定的题目沿用冻结方案。主表收录临时卷上每一个计划位置的试次，包括模型超时和调用失败。官方镜像在实验专用的 Docker 虚拟机中按题拉取、判分、释放。

14:44（UTC+8）复核原 Docker Desktop，健康接口和引擎信息接口均返回 200，原有 Flask 镜像可按固定摘要读取。后续试次继续使用同一评测虚拟机。

Requests-1921 的官方测试包含对 httpbin.org 的历史 HTTP 和 HTTPS 请求。使用公网服务时，参考补丁的 6 项 FAIL_TO_PASS 中有 3 项失败，107 项 PASS_TO_PASS 中有 12 项失败。日志包含连接关闭、响应不符和旧证书链校验错误。随后在独立 Docker 网络中启动按摘要固定的上游 httpbin，在一次性评分容器中解析这个域名，并为测试环境原有 CA 包追加本次服务的 CA。源仓库、官方测试、数据集中的用例列表和评分算法均取原始版本。参考补丁随后通过 6/6 和 107/107，空白对照通过 5/6 和 107/107。该依赖配置在模型运行前完成验证，作用于参考、空白和候选补丁的外部判分。[公网参考补丁回执](requests-network/reference-offsite.json) · [本地服务参考回执](../controls/psf__requests-1921/reference.json) · [空白对照](../controls/psf__requests-1921/starter.json) · [httpbin 上游](https://github.com/postmanlabs/httpbin)

Requests-2931 的两项公开测试要求连接 10.255.255.1 时在 0.1 秒内发生连接超时。最初路由产生了读取超时，参考补丁的两个 PASS_TO_PASS 用例因此失败。实验专用虚拟机随后创建 Docker 网桥，让该地址保持未分配并排除在容器地址池之外。原有测试在普通评分容器中均通过。官方参考结果为 1/1 FAIL_TO_PASS、84/84 PASS_TO_PASS。该镜像还缺少 pytest-httpbin，整份测试文件有 81 个不在官方两组清单内的用例遇到 fixture 错误。这里的通过率按 Verified 清单计算。[原路由回执](requests-network/reference-routed-2931.json) · [参考回执](../controls/psf__requests-2931/reference.json) · [空白对照](../controls/psf__requests-2931/starter.json)

在两个参考补丁的完整文件测试中，Requests-1921 另有一个清单外用例 `test_conflicting_post_params` 失败。Requests-2931 的完整输出为 86 项通过、1 项预期失败和上述 81 项 fixture 错误。[两次网络配置前后的 pytest 摘要与错误摘录](requests-network/observed.json)
