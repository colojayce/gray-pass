# Graycap：Magpie 供应商插件

这个插件按自定义 OpenAI 供应商接入，并按 Gray 的 Chat Completions 要求保住输出上限和已检测到的能力。它不会给模型强加没有的功能。

模型能力只采用上游 `/models` 已经写明的标记。插件列模型时只请求 `/models`，不会为了探测能力再向上游发送对话请求。

带上限的请求仍会截断超长输出，并在因上限结束时返回 `finish_reason=length`。带 `tools` 的请求会保留 `tool_calls`、调用 id 和 `finish_reason=tool_calls`。`response_format`、`reasoning_effort` 和图片输入会原样转给上游。

上游在 200 的回答里报错或中途断开时，插件返回对应的错误状态码，不会当成正常结束。插件自己不重试。

## 结构化输出

有的上游接受 `response_format`，却不把 Schema 交给模型。所有要求 JSON 的请求都这样处理，只问一次：

1. 带 `json_schema` 时，在系统提示里也写明 Schema。会多一些输入 Token，数量取决于 Schema 的大小。
2. 回答外面有代码框或说明文字时，只留下符合 Schema 的那段 JSON。没有符合的就原样返回，不会编造。

这不等于上游的严格模式：Schema 很复杂时，模型仍可能写错。

## 安装

```bash
magpie plugin add github:colojayce/gray-pass
magpie plugin login graycap
```

登录有两种方式：

1. 填写 OpenAI 兼容地址和 API key。每个密钥是一个独立账号，同一地址可以加多把密钥。插件会先请求 `/models`，地址或密钥不对就不会保存。
2. 导入 JSON，例如 `{"url":"https://example.com/v1","key":"sk-..."}`。

登录成功后，Providers 里每把密钥是一行，名称是上游主机加上密钥末四位。用量卡片不读取厂商额度。

模型列表只请求上游 `/models`。

Gray 接入时使用 `graycap/<上游模型名>`。只声明上游模型列表里已经写明的能力。

## 测试

```bash
npm install
npm test
```
