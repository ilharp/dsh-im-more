// @ts-check
import starlight from '@astrojs/starlight'
import { defineConfig } from 'astro/config'
import starlightLlmsTxt from 'starlight-llms-txt'
import starlightMdTxt from 'starlight-md-txt'

const platforms = [
  { id: 'telegram', zh: 'Telegram', en: 'Telegram' },
  { id: 'discord', zh: 'Discord', en: 'Discord' },
  { id: 'dingtalk', zh: '钉钉', en: 'DingTalk' },
  { id: 'kook', zh: 'KOOK', en: 'KOOK' },
  { id: 'onebot', zh: 'OneBot 11', en: 'OneBot 11' },
  { id: 'milky', zh: 'Milky', en: 'Milky' },
  { id: 'slack', zh: 'Slack', en: 'Slack' },
  { id: 'zulip', zh: 'Zulip', en: 'Zulip' },
  { id: 'mail', zh: '邮件', en: 'Mail' },
  { id: 'matrix', zh: 'Matrix', en: 'Matrix' },
  { id: 'line', zh: 'LINE', en: 'LINE' },
  { id: 'whatsapp', zh: 'WhatsApp', en: 'WhatsApp' },
  { id: 'wecom', zh: '企业微信', en: 'WeCom' },
]

export default defineConfig({
  site: 'https://im-more.ilharper.com',
  integrations: [
    starlight({
      title: 'dsh-im-more',
      logo: {
        src: './src/assets/icon.png',
      },
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/ilharp/dsh-im-more',
        },
      ],
      defaultLocale: 'root',
      locales: {
        root: { label: '简体中文', lang: 'zh-CN' },
        en: { label: 'English' },
      },
      customCss: ['./src/styles/sidebar.css', './src/styles/matrix.css'],
      plugins: [
        starlightLlmsTxt({
          projectName: 'dsh-im-more',
          description:
            'More adapters for official dsh-im, including OneBot, Milky, Telegram, Slack, Discord, DingTalk, KOOK, Zulip, Mail, Matrix, LINE, WhatsApp, WeCom',
          optionalLinks: [
            {
              label: 'English documentation',
              url: 'https://im-more.ilharper.com/en/',
            },
            {
              label: 'GitHub repository',
              url: 'https://github.com/ilharp/dsh-im-more',
            },
          ],
          // Drop the heading anchor links Starlight renders, whose screen-reader
          // text would otherwise become "Section titled …" in the output.
          customSelectors: { all: ['a.sl-anchor-link'] },
        }),
        starlightMdTxt({ alternateLink: true, absoluteLinks: true }),
      ],
      sidebar: [
        { label: '起步', translations: { en: 'Get started' }, link: '/' },
        {
          label: '功能矩阵',
          translations: { en: 'Feature matrix' },
          slug: 'features',
        },
        ...platforms.map((platform) => ({
          label: platform.zh,
          translations: { en: platform.en },
          collapsed: true,
          items: [
            {
              label: '起步',
              translations: { en: 'Get started' },
              slug: `platforms/${platform.id}`,
            },
          ],
        })),
        {
          label: '更多',
          translations: { en: 'More' },
          collapsed: true,
          items: [
            {
              label: '支持矩阵',
              translations: { en: 'Support matrix' },
              slug: 'support',
            },
          ],
        },
      ],
    }),
  ],
})
