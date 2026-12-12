// RailTally's colours on VitePress's default theme ("quiet green", apps/web/src/theme.ts).
// The system font like the other faces, so the theme without VitePress's bundled Inter.
import { type Theme, useData } from 'vitepress';
import DefaultTheme, { VPImage } from 'vitepress/theme-without-fonts';
import { defineComponent, h } from 'vue';
import { data as logoFile } from './logo.data.ts';
import { inlineLogo } from './logo.ts';
import './custom.css';

const logo = inlineLogo(logoFile);
const LOGO_PATH = '/logo.svg';

/** The home page's big logo, inline when the page shows the logo file, else VitePress's own. */
const HeroImage = defineComponent(() => {
  const { frontmatter } = useData();
  return () => {
    const image = frontmatter.value.hero?.image;
    if (!image) return null;
    if (logo && image.src === LOGO_PATH) {
      return h('span', { class: 'image-src rt-logo', role: 'img', 'aria-label': image.alt ?? '', innerHTML: logo });
    }
    return h(VPImage, { class: 'image-src', image });
  };
});

export default {
  extends: DefaultTheme,
  // The logos inline (header and home page), so they follow the guide's light/dark switch.
  // custom.css hides the header's <img> logo once the inline one is there.
  Layout: () =>
    h(DefaultTheme.Layout, null, {
      'nav-bar-title-before': () => (logo ? h('span', { class: 'rt-logo', innerHTML: logo }) : null),
      'home-hero-image': () => h(HeroImage),
    }),
} satisfies Theme;
