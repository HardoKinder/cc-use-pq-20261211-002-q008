# 管网巡检分段资料核验台

离线核对虚构巡检资料。项目所做的判定只用于复查材料覆盖情况，输入不连接现场设备。里程和分钟用非负整数，所有范围左闭右开。

## 文件与留档

`npm test` 执行测试，`npm run build` 生成编译产物，`npm run acceptance` 演示迟到见证与已签报告回读，`npm run junction-demo` 演示两段设备资料的界点合并、参照不符与半条补送。运行 `npm run survey-stream -- help` 查看选项。

- 测试范围文件列出管段、复查区域、设备的有效检定时间和观察员的授权范围。一个观察组无论几人提交，同一处只算一个独立见证。
- 来源清单列渠道名及相对路径。只读该清单目录下的相应文件。
- 观察文件列实际采样编号、管段区间、观察及送达时刻。观察范围须落在实际记录之内。
- `preview` 读取本期截止，`issue` 保存报告及摘要，`verify` 用原输入复验。报告不会用最新覆盖结论替换历史档。
- `evidence` 回读采样字节，`compare` 对照两期空间覆盖和所用凭据，`summary` 汇总待复查范围。
- `dossier` 汇编指定且足证的区域； `followup` 计算可安排的复查范围； `spot-check` 匹配报告与单独的现场核对记载。三类凭据可以分别签出并复验。
- `junction` 判定两份不同设备区段在交接界点是否真正连续； `issue-junction` 保存界点判断信封， `verify-junction` 用原归档与交界材料复验。 `handover` 是同一命令的别名。

## 记录格式

字段以分号分隔。引号内允许分号、换行和 CR，双引号写成两个连续双引号。记录终止符为引号外的 LF 或 CRLF。最后一条缺少终止符时保留错误范围，无效字段不插入采样序列。

| 类型 | 公共字段后的专有字段 |
| --- | --- |
| B | 设备、管段 |
| S | 渠道、采样编号、里程起止、结果、说明 |
| E | 结束状态 |

类型之后依次为巡检段编号、序号、发生分钟、收到分钟。采样渠道为 `image` 或 `measurement`，结果为 `usable` 或 `obscured`。收齐并确认 `complete` 的段才参与覆盖判定，其它状态仍保留在相应的管段报告。覆盖一处所需的图像、测量和独立观察均需足证。原始字节位置跨行、跨编码字符依然指向同一来件。

合成文件示例见 `tests/fixtures.ts`，独立核对和后续计划的例子见 `tests/secondary.test.ts`。

## 交接界点判断（junction）

材料包中的连续区间有时由同一管段上两台设备的两段完整资料共同证明。`junction` 以一份已签审计（`issue` 的归档）为基准，读取界点交接包，独立从两段归档采样的实际起止推出界点坐标，并核对补送的交界处观察：

```
survey-stream junction --archive audit.json --packet junction.json --at 22 \
  [--scope scope.json] [--sources sources.json] [--width 8192]
survey-stream issue-junction --archive audit.json --packet junction.json --out junction-signed.json [--at 22] [--scope ...] [--sources ...]
survey-stream verify-junction --archive audit.json --packet junction.json --out junction-signed.json [--scope ...] [--sources ...]
```

交接包格式为 `survey-junction-packet/1`：`audit` 为所依据归档的校验和；`cutoff` 可选（命令行 `--at` 优先）；`supplement` 是相对交接包目录的界点观察流文件名（不得逃出该目录）；`junctions[]` 每项含 `id`、`pipe`、可选 `zone`、共同物理参照 `reference`、声称坐标 `at`，以及恰好两个 `sides`（各给 `leg` 与该侧所对应的 `reference`，可选 `claimedEdge`）。包内也可用 `observations` 直接夹带界点观察行。

合并为同一可复查范围（`decision: "continuous"`）必须同时满足：

1. 两段均为收齐确认的完整巡检段，实际采样范围在界点相接（由归档采样推出的 `position`，不采信声称数字）；
2. 两侧声明的物理参照都存在且彼此相同，并且界点观察引用同一参照——起止数字恰好相等而缺少同一实地点确证时，判定 `reference_mismatch` 或 `reference_unstated`，不得冒充连续；
3. 有足证的独立交界处观察：完整送达、不晚于截止时刻、观察员对该管段有权限（提供 `--scope` 时）、区间触及界点、状态 `confirmed`，并按观察组去重后至少有一个独立见证组（同一组多人提交只算一组；包内可用 `requiredWitnesses` 提高组数门槛）。区域覆盖本身所需的图像、测量与见证组数仍由原审计按 scope 的 `witnesses` 判定，界点判定不改动已签结论。

其余情形给出 `separate`（含 `reference_mismatch`、`reference_unstated`、`missing_junction_observation`、`junction_receipt_incomplete`、`insufficient_independent_witnesses`、`observation_obscured`、`conflicting_junction_evidence` 等原因）或 `gap`（两段实际端点之间恰有未覆盖窗口，如 `[99,100)`）。报告顶层 `separateRegions` 列出可分别办理但尚不能合在一起的两侧区域，`combinedScopes` 只收录真正合并的范围；每条判定还回列所用界点观察、两侧边界采样与见证。提供 `--sources` 时会用 `evidence` 同款字节校验回读边界采样原始记录并重新解析起止数字；提供 `--scope` 时还校验其摘要与归档一致。已签的单段审计不受界点判定影响，仍可用原 `scope/sources/observations` 经 `verify` 按当时原料复验。

界点补送流使用与 B/S/E 相同的分号记录状态机，类型为 `J`：

```
J;界点编号;序号;发生分钟;收到分钟;观察员;物理参照;里程起;里程止;confirmed|obscured
```

最后一条缺少终止符的“半条”会以 `format:tail` 保留字节跨度并进入 `supplementIssues`，不会成为界点见证；引号、非法 UTF-8、超长等语法故障同样逐条留档，不影响其余完整记录。
