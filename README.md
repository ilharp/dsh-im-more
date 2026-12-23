<div align="center">
  <a href="https://im-more.ilharper.com" target="_blank">
    <img width="160" src="https://im-more.ilharper.com/icon.png" alt="Logo">
  </a>
  <h1><a href="https://im-more.ilharper.com" target="_blank">dsh-im-more</a></h1>
  <p>为 DeepSeek Harness 官方 dsh-im 添加更多适配器支持</p>

</div>

## 安装

> [!TIP]
> 不想自己装？把下面这句话交给你的 agent：
>
> 读 <https://im-more.ilharper.com/llms.txt> 并安装所有插件，然后告诉我怎么添加机器人。

由于 dsh-im-more 是在官方 dsh-im 套件基础上添加功能，安装 dsh-im-more 前，你需要先：

- 在 DeepSeek Harness 的「插件」页安装并启用了 `@deepseek-ai/dsh-im-bundle`。
- 在「插件」页启用了「自定义插件索引」插件。

然后，在「插件」页切换到「发现」Tab，点击「添加索引源」并填入：

```
https://im-more.ilharper.com/market/index.json
```

即可看到 dsh-im-more 的插件列表。

在索引里安装 `dsh-im-more`，再安装至少一个平台插件，并启用他们，侧栏中会立即出现 im-more 按钮。

![dsh-im-more 索引](packages/docs/src/assets/market.png)

### 手动安装

```sh
dsh plugin --profile web add @deepseek-ai/dsh-im-bundle dsh-im-more <平台插件>
```

可用的平台插件列表：

- `@im-more/dsh-telegram`
- `@im-more/dsh-discord`
- `@im-more/dsh-dingtalk`
- `@im-more/dsh-kook`
- `@im-more/dsh-onebot`
- `@im-more/dsh-milky`
- `@im-more/dsh-slack`
- `@im-more/dsh-zulip`
- `@im-more/dsh-mail`
- `@im-more/dsh-matrix`
- `@im-more/dsh-line`
- `@im-more/dsh-whatsapp`
- `@im-more/dsh-wecom`

## 起步

点击左侧栏的「im-more」，然后点击右上角的「添加机器人」，选择平台并填写所需信息以及 Agent preset 和模型。你需要在
[在线文档](https://im-more.ilharper.com) 查看各个平台的对应指南。

填写完成后点击「添加机器人」并在成功页点击「完成」，一切正常的话，你就可以开始和你的 Bot 聊天了。

## 功能矩阵

![功能矩阵](packages/docs/public/features.svg)

## 支持矩阵

DSH \ im-more|0.1.0|0.1.1|0.1.3
-|-|-|-
v0.2.3-alpha.4|:white_check_mark:|:white_check_mark:|:white_check_mark:
v0.3.0-rc.4|||:white_check_mark:

## 许可

MIT
