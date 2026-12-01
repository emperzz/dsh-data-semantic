# DSH 语义工作台

从 DeepSeek Harness 的原生侧栏打开语义工作台。当前版本可读取宿主侧语义服务状态并返回原会话。

## 本地开发

使用 Node.js 24.9 或更高版本及 npm。在仓库根目录运行以下命令。

```sh
npm ci
npm run build
npm run dev
```

在浏览器打开终端输出的 `dsh web:` 地址。首次打开需要保留该地址中的认证参数。在全新实例中确认预览版说明。如果出现登录引导，依次选择「添加 API Key」和「稍后配置」即可继续使用工作台。然后从 DSH 新建会话，点击侧栏中的「语义工作台」，确认显示「语义服务已就绪」，再点击「返回会话」。

宿主默认监听 `127.0.0.1:3080`。用 `npm run dev -- --port 3081` 改用其他端口，或传入 `--port 0` 让系统分配端口。在运行终端按 `Ctrl+C` 停止宿主。修改插件后重新运行 `npm run build` 并重启。

运行数据默认位于项目的 `.dsh/`，profile 位于 `.dsh/profiles/semantic-workbench/`，DSH 首次自动创建的默认工作区位于 `.dsh/deepseek-harness/default-workspace/`。可以用环境变量 `SEMANTIC_DSH_HOME` 指定专用目录，相对路径以仓库根目录为基准。验收时选择空目录以获得全新的 profile。

## 知识契约校验

在仓库根目录运行。

```sh
npm run validate:schema
npm run validate:catalog -- "./path/to/catalog"
```

第一条命令编译五类文档契约，核对资产与字段模型清单，并验证合成正反例。第二条命令接受绝对路径或相对于当前目录的路径，直接指向存放 `assets/`、`fields/`、`metrics/`、`domain/`、`changes/` 的目录。各子目录可省略，已存在的空目录校验成功。路径无法读取或出现校验诊断时，命令以状态码 1 退出。两条命令可以独立于 DSH 运行，目录校验只读。

工作区内可从 `dsh-semantic-core` 导入 `loadSchemaBundle`、`loadKnowledgeModels`、`validateCandidate` 和 `validateCatalog`。资源版本和示例见[知识契约说明](packages/semantic-core/schema/README.md)。

## 验证

```sh
npm run dev -- --version
npm run dev -- --dump-config
npm run typecheck
npm run build
npm test
npx playwright install chromium
npm run test:browser
```

`--version` 应输出 `0.2.2-rc.5`。配置输出应包含 `id: semantic-workbench` 和 `name: dsh-semantic-plugin`。`npm test` 验证工作区 bundle 装配、端口冲突、停止重启和插件释放。浏览器测试在临时运行目录中验证原生侧栏、三种状态以及会话标识。若使用本机已安装的 Chrome，可设置 `SEMANTIC_BROWSER_CHANNEL=chrome` 后直接运行 `npm run test:browser`。
