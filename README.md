# Loan Proof · 融资材料核验

[打开在线演示](https://paroniriaa.github.io/loan-proof/)　·　[后端状态](https://loan-proof-api.paroniriaa.workers.dev/api/health)　·　[业务规则](src/ledger.js)　·　[自动化测试](test/)

同一模型读同一批虚构贷款材料。左栏保留模型直接回答，右栏让模型查阅原件、追查放款，再用独立规则重算本金并控制复核。两边都可能把金额算对。试着在缺少完整月结明细时点一次提交。

![实际页面，金额一致但缺少整月明细](docs/reconciliation.png)

### 两分钟体验

1. 从送审稿和台账的 3,500 万开始。打开「查看依据」，检查 530 万的还款中有多少是本金。
2. 补入放款回单。差额归零后点「试着提交复核」。检查缺失的材料、留存的草稿与实际创建的复核任务数。
3. 补齐六月明细，模拟复核人签认。撤下刚才那份明细，看旧签认是否仍适用于新版。
4. 在「操作记录」中试试七月结算和 480 万部分放款。点「调用日志」检查模型选择的函数、参数、返回、原答、统计和同一份输入的指纹。

### 运行机制

- [材料](src/materials.js)为可读文本摘录，包含混合单位、原件页码与表格位置。两路共享完整材料、问题与业务口径。Harness 另获两个只读函数以及调用说明。每组新输入正常需要三次模型生成，直接答复一次，选择工具一次，收到工具结果后答复一次。
- [模型工具](src/agent.js) **trace_drawdown** 按申请编号查实际放款，**read_loan_document** 按授权材料编号返回原件。服务端验证参数和访问范围，拒绝不在清单内的动作。**reconcile_principal** 是每次强制执行的程序步骤，日志与模型选择分开记录。
- [规则引擎](src/ledger.js)按明确格式解析文本，使用整数分，区分申请、结算、本金和利息，校验主体、覆盖期、同流水冲突和重复记录。月结明细作为独立核对依据。大模型没有提交或签认权限，原始回答可能错误。页面对部分明显的文本矛盾提供提示，最终状态依赖规则。
- [后端](worker.js)只接受有限的操作序列，重新构造版本，拒绝上传实际文件、任意提示和自报审批结果。浏览器使用同一规则独立核对服务器结果。状态由动作历史重建，刷新后重置。角色、内部任务和签认属模拟，没有向外发件，也没有正式身份认证和持久化审计。
- 云端 Workers AI 默认使用 GLM-4.7-Flash。模型名和运行编号见页面。相同输入可复用本次会话记录，边缘节点缓存约 20 分钟，界面会显示来源。设置按节点、按 IP 限流。若连接或模型失败，可以手动选择「实测回放」。[回放记录](public/runs/)来自本地 Qwen3-4B 的真实调用，每次仍重算规则。模型原答不会被预设文案替换。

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

也可在**服务端**设置 LLM_BASE_URL、LLM_MODEL 和 LLM_KEY 切换至支持原生工具调用的 OpenAI 兼容接口，或设置 GEMINI_API_KEY 和可选的 GEMINI_MODEL 使用 [Gemini 适配器](server/gemini.js)。不要把密钥写进前端或 Git。缺少模型时可以从右上角「模型与规则」进入实测回放。

### 自行部署

1. 登录 Cloudflare，按 [wrangler.jsonc](wrangler.jsonc) 配置 Workers AI 绑定和限流。把 [worker.js](worker.js) 允许的前端来源改成自己的 Pages 域名。使用 Wrangler 4 部署。可选的 Gemini 凭据用 Wrangler secret 设置。
2. 将 [public/app.js](public/app.js) 的 API 地址改为自己的 Worker，打开 GitHub Pages 的 GitHub Actions 发布方式。推送到 main 后，[工作流](.github/workflows/pages.yml)运行测试并仅发布构建产物。Worker 和网页分别部署，修改核验逻辑时需一起更新。
3. 静态产物可用 `node tools/build.js` 生成。材料或口径变更后，使用 `node tools/capture.js` 重新采集五组真实记录，再跑测试。对外展示前，先在本地检查所有合成输入与返回内容。

### 验证

完整的浏览器走查使用单独安装的 Playwright 与 Chromium，可用 CHROME_PATH 指定本机 Chrome。浏览器测试会触发真实推理，可能消耗当前服务商的配额。

~~~sh
node tools/smoke.cjs
node tools/smoke.cjs https://paroniriaa.github.io/loan-proof/
~~~

样例中的企业、合同与金额均为虚构。仅覆盖固定格式的案例，限产品和工程演示。对照结果不代表任一模型的通用准确率，也不能用于真实授信、审计或付款。

页面的并列对照与可展开工具记录受到 [DataGate](https://github.com/yang00333/datagate) 启发。贷款凭证、核验规则、签认流程和工具实现均针对本例设计。
