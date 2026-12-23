<div align="center">
  <a href="https://im-more.ilharper.com" target="_blank">
    <img width="160" src="https://im-more.ilharper.com/icon.png" alt="Logo">
  </a>
  <h1><a href="https://im-more.ilharper.com" target="_blank">dsh-im-more</a></h1>
  <p>More adapters for official dsh-im</p>

</div>

## Install

> [!TIP]
> Rather not install it yourself? Hand it to your agent:
>
> Read <https://im-more.ilharper.com/llms.txt> and install all the plugins, then tell me how to add a bot.

dsh-im-more adds features on top of the official dsh-im suite, so before installing it:

- Install and enable `@deepseek-ai/dsh-im-bundle` on DeepSeek Harness's **Plugins** page.
- Enable the **Custom plugin indexes** plugin on the **Plugins** page.

Then switch to the **Discover** tab on the **Plugins** page, select **Add index source**, and enter:

```
https://im-more.ilharper.com/market/index.json
```

The dsh-im-more plugin list then appears.

Install `dsh-im-more` and at least one platform plugin from the index, and enable them; the im-more button then appears in the sidebar immediately.

![The dsh-im-more index](packages/docs/src/assets/market.png)

### Manual install

```sh
dsh plugin --profile web add @deepseek-ai/dsh-im-bundle dsh-im-more <platform plugin>
```

Available platform plugins:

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

## Get started

Select **im-more** in the left sidebar, then select **Add bot** in the top right, choose a platform, and fill in what it asks for along with Agent preset and model. Each platform's guide is in the [online documentation](https://im-more.ilharper.com).

When you are done, select **Add bot** and then **Done** on the success page. If everything checks out, you can start chatting with your bot.

## Feature Matrix

![Feature matrix](packages/docs/public/features.svg)

## Support Matrix

DSH \ im-more|0.1.0|0.1.1|0.1.3
-|-|-|-
v0.2.3-alpha.4|:white_check_mark:|:white_check_mark:|:white_check_mark:
v0.3.0-rc.4|||:white_check_mark:

## LICENSE

MIT
