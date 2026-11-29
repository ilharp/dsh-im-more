// @ts-check
import starlight from '@astrojs/starlight'
import { defineConfig } from 'astro/config'

export default defineConfig({
  integrations: [
    starlight({
      title: 'dsh-im-more',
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
