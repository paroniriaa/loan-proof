# Loan Proof · 融资材料核验

[中英项目介绍](https://paroniriaa.github.io/loan-proof/)　·　[进入实时演示](https://paroniriaa.github.io/loan-proof/#demo)　·　[后端状态](https://loan-proof-api.paroniriaa.workers.dev/api/health)　·　[业务规则](src/ledger.js)　·　[自动化测试](test/)

同一模型读同一批虚构贷款材料。左栏保留模型直接回答，右栏让模型查阅原件、追查放款，再用独立规则重算本金并控制复核。两边都可能把金额算对。试着在缺少完整月结明细时点一次提交。

![Loan Proof 双语项目介绍与交互流程](docs/overview.png)

### Live comparison

[Open the showcase](https://paroniriaa.github.io/loan-proof/) and choose **EN**. Explore the sample extracts, tool boundaries, review gates and stack, then [open the live demo](https://paroniriaa.github.io/loan-proof/#demo) and choose **Gemini 3.5 Flash-Lite** or **GLM-4.7-Flash** before selecting **Start both live runs**. The same model receives one shared question, six synthetic records and the same accounting rules. Follow the real tool calls and independent policy checks on the right. Each rerun starts fresh. Switching languages preserves the current run, original documents and raw replies.

![核验页面，金额一致但缺少整月明细](docs/reconciliation.png)

### 两分钟体验

1. 打开「实时演示」，左上角选用 Gemini 或 GLM，点「同时开始实时推理」。观察两边的返回顺序。右侧按时间列出模型查流水、程序复算、提交检查和模型解释。打开「查看依据」，检查 530 万的还款中有多少是本金。
2. 补入放款回单。差额归零后点「试着提交复核」。检查缺失的材料、留存的草稿与实际创建的复核任务数。
3. 补齐六月明细，模拟复核人签认。撤下刚才那份明细，看旧签认是否仍适用于新版。
4. 在「操作记录」中试试七月结算和 480 万部分放款。点「调用日志」检查模型选择的函数、参数、返回、原答、统计和同一份输入的指纹。

### 运行机制

- [材料](src/materials.js)为可读文本摘录，包含混合单位、原件页码与表格位置。两路共享完整材料、问题与业务口径。Harness 另获两个只读函数以及调用说明。每组新输入正常需要三次模型生成，直接答复一次，选择工具一次，收到工具结果后答复一次。
- [模型工具](src/agent.js) **trace_drawdown** 按申请编号查实际放款，**read_loan_document** 按授权材料编号返回原件。服务端验证参数和访问范围，拒绝不在清单内的动作。**reconcile_principal** 是每次强制执行的程序步骤，日志与模型选择分开记录。
- [规则引擎](src/ledger.js)按明确格式解析文本，使用整数分，区分申请、结算、本金和利息，校验主体、覆盖期、同流水冲突和重复记录。月结明细作为独立核对依据。大模型没有提交或签认权限，原始回答可能错误。页面只对能从常见中英文句式识别的明确矛盾给出提示。文字提示不改变原答或提交状态。「模型解释」前的黄色感叹号表示规则已拦截，绿勾表示可以提交或本版签认有效。
- [后端](worker.js)只接受有限的操作序列，重新构造版本，拒绝上传实际文件、任意提示和自报审批结果。浏览器使用同一规则独立核对服务器结果。状态由动作历史重建，刷新后重置。角色、内部任务和签认属模拟，没有向外发件，也没有正式身份认证和持久化审计。
- 云端默认使用 Gemini 3.5 Flash-Lite，可选 Workers AI 的 GLM-4.7-Flash。两路和后续解释始终用同一模型。页面底部显示本地等待秒数，超过 8 秒可手动换模型，用同一批材料重新开始两路推理。若遇上游配额限制，可在左上角换模型并重试。已经发出的请求可能计入配额。
- 首页和演示准备页不调用模型。点击启动、实时重跑和修改材料都会并发发起两路模型请求，后端和浏览器不缓存推理结果。点试提交和签认时只检查业务状态，保留该版的原始模型记录。每个节点按 IP 每分钟限制 12 次模型对照和 60 次 API 请求。若连接或模型失败，可手动选择「实测回放」。[回放记录](public/runs/)来自本地 Qwen3-4B 的真实调用，只重算规则，重置后恢复实时模式。
- [流式接口](src/api.js) 接收 `POST /api/live` 与单字段 JSON `{"actions":[]}`，可选 `X-Loan-Model` 请求头仅接受 `gemini` 或 `glm`。接口以 NDJSON 逐条返回启动、请求、工具调用及结果、提交检查、模型答复和最终记录。每条事件有运行编号和从服务器启动本轮起算的毫秒数。直接答复到达即显示。同一时刻完成的右侧检查按先后依次展开，行间留出 480 毫秒阅读间隔。系统启用减少动态效果时无间隔。原始时间不受影响。
- [浏览器校验](src/live.js) 检查事件顺序、运行编号、输入指纹、实时回答与最终记录的一致性，并按原件重新执行工具。若流中断或数据不一致，阻止流转并允许手动重试。语言切换不重启任务。新一轮按所选语言请求模型作答，原始材料始终为中文。输入指纹仅覆盖共同的业务问题、规则和材料，不包括语言指令与两路各自的工具设置。

### 本地运行

需要 Node.js 24。应用与离线单元测试不需要第三方运行时包。

~~~sh
node --test
node server/local.js
~~~

打开 [localhost:8787](http://127.0.0.1:8787/)。默认请求本机 llama.cpp 的 OpenAI 兼容接口。要开始在线核验，先在独立终端启动模型。以下参数适用于已测试的 [llama.cpp](https://github.com/ggml-org/llama.cpp) 和 [Qwen3-4B GGUF](https://huggingface.co/Qwen/Qwen3-4B-GGUF)。

~~~sh
llama-server -m Qwen3-4B-Q4_K_M.gguf --alias Qwen3-4B-Q4_K_M --host 127.0.0.1 --port 18467 -c 16384 -np 2 --jinja --reasoning off --no-webui
~~~

也可在**服务端**设置 LLM_BASE_URL、LLM_MODEL 和 LLM_KEY 切换至支持原生工具调用的 OpenAI 兼容接口，或设置 GEMINI_API_KEY 和可选的 GEMINI_MODEL 使用 [Gemini 适配器](server/gemini.js)。不要把密钥写进前端或 Git。缺少模型时可以点击演示页左上角模型名称，从「模型与规则」进入实测回放。

### 自行部署

1. 登录 Cloudflare，按 [wrangler.jsonc](wrangler.jsonc) 配置 Workers AI 绑定和限流。把 [worker.js](worker.js) 允许的前端来源改成自己的 Pages 域名。使用 Wrangler 4 部署。用 `npx wrangler secret put GEMINI_API_KEY` 在提示符处输入服务端密钥。默认选用 `gemini-3.5-flash-lite`，项目限额可在 [AI Studio](https://aistudio.google.com/rate-limit) 查看。若只用 Workers AI，可将前端 `selected` 和后端 `DEFAULT_PROVIDER` 均设为 `glm`。未配置密钥时，显式指定 Gemini 的请求返回 503。
2. 将 [public/app.js](public/app.js) 的 API 地址改为自己的 Worker，打开 GitHub Pages 的 GitHub Actions 发布方式。推送到 main 后，[工作流](.github/workflows/pages.yml)运行测试并仅发布构建产物。Worker 和网页分别部署，修改核验逻辑时需一起更新。
3. 静态产物可用 `node tools/build.js` 生成。材料或口径变更后，使用 `node tools/capture.js` 重新采集五组真实记录，再跑测试。对外展示前，先在本地检查所有合成输入与返回内容。

### 验证

完整的浏览器走查使用单独安装的 Playwright 与 Chromium，可用 CHROME_PATH 指定本机 Chrome。浏览器测试会触发真实推理，可能消耗当前服务商的配额。

~~~sh
node tools/ui-check.cjs
node tools/smoke.cjs
node tools/smoke.cjs https://paroniriaa.github.io/loan-proof/
node tools/smoke.cjs https://paroniriaa.github.io/loan-proof/ glm
~~~

样例中的企业、合同与金额均为虚构。仅覆盖固定格式的案例，限产品和工程演示。对照结果不代表任一模型的通用准确率，也不能用于真实授信、审计或付款。

页面的并列对照与可展开工具记录受到 [DataGate](https://github.com/yang00333/datagate) 启发。贷款凭证、核验规则、签认流程和工具实现均针对本例设计。
