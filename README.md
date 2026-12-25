# Graycap：Magpie 供应商插件

这个插件按自定义 OpenAI 供应商接入，并按 Gray 的 Chat Completions 要求保住输出上限和已检测到的能力。它不会给模型强加没有的功能。

登录后会探测每个上游模型实际能通过的 Gray 能力：`tools`、`structured_output`、`reasoning`、`vision`。只有探测通过的能力才会写到 Magpie 的模型标记上。

带上限的请求仍会截断超长输出，并在因上限结束时返回 `finish_reason=length`。带 `tools` 的请求会保留 `tool_calls`、调用 id 和 `finish_reason=tool_calls`。`response_format`、`reasoning_effort` 和图片输入会原样转给上游。

## 安装

```bash
magpie plugin add github:colojayce/gray-pass
magpie plugin login graycap
```

登录有两种方式：

1. 填写 OpenAI 兼容地址和 API key。每个密钥是一个独立账号，同一地址可以加多把密钥。插件会先请求 `/models`，地址或密钥不对就不会保存。
2. 导入 JSON，例如 `{"url":"https://example.com/v1","key":"sk-..."}`。

登录成功后，Providers 里会出现用量卡片，显示上游主机和模型数量。

Gray 接入时使用 `graycap/<上游模型名>`。只声明该模型探测通过的能力。

## 测试

```bash
npm install
npm test
```
