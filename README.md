# Graycap：Magpie 供应商插件

这个插件让 Magpie 上的 Chat Completions 遵守 `max_tokens` 和 `max_completion_tokens`。上游如果忽略输出上限，插件会自己截断回答，并在因上限结束时返回 `finish_reason=length`。

默认把请求转到 `supergpt/gpt-6.3-astra`。Gray 接入时使用模型名 `graycap/gpt-6.3-astra`。

## 安装

```bash
magpie plugin add github:colojayce/gray-pass
magpie plugin login graycap
```

登录时填一把能调用当前 Magpie 网关的密钥。插件会把请求转到原来的上游模型，避免再次进入自己。

如需改上游地址或模型名：

```bash
magpie plugin options graycap '{"upstreamBase":"https://your-magpie.example/v1","upstreamModel":"supergpt/gpt-6.3-astra"}'
```

Docker 中的 Magpie 也可以先把本仓库克隆到容器能读到的目录，再执行 `magpie plugin add`。

## 测试

```bash
npm install
npm test
```

Gray 侧把模型改成 `graycap/gpt-6.3-astra` 后，再跑 Chat Completions 的基本检查和输出上限检查。
