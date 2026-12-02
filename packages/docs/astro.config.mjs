// @ts-check
import starlight from '@astrojs/starlight'
import { defineConfig } from 'astro/config'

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
      sidebar: [],
    }),
  ],
})
