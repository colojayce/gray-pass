# Graycap：Magpie 供应商插件

这个插件按自定义 OpenAI 供应商的方式接入：需要填写上游 URL 和 API key。它让 Chat Completions 遵守 `max_tokens` 和 `max_completion_tokens`。上游如果忽略输出上限，插件会自己截断回答，并在因上限结束时返回 `finish_reason=length`。

模型列表来自上游的 `/v1/models`，请求里的模型名会原样转给上游。

## 安装

```bash
magpie plugin add github:colojayce/gray-pass
magpie plugin login graycap
```

登录时依次填写：

1. OpenAI 兼容地址，以 `/v1` 结尾，例如 `https://example.com/v1`
2. 这个地址对应的 API key

Gray 接入时使用 `graycap/<上游模型名>`。

Docker 中的 Magpie 也可以先把本仓库克隆到容器能读到的目录，再执行 `magpie plugin add`。

## 测试

```bash
npm install
npm test
```
