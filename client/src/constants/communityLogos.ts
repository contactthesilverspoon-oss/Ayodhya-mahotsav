export interface CommunityLogoItem {
  readonly id: string;
  readonly name: string;
  readonly src: string;
  readonly width: number;
  readonly height: number;
}

export const MAIN_EVENT_BRAND = {
  name: 'UP Creators Award',
  logoSrc: '/assets/logos/creator%20award%20logo.webp',
  width: 960,
  height: 960,
} as const;

export const COMMUNITY_SHOWCASE_HEADER = {
  title: 'Our Community',
  subtitle: 'The names behind the celebration',
} as const;

export const COMMUNITY_LOGOS: readonly CommunityLogoItem[] = [
  {
    id: 'up-creators-award',
    name: 'UP Creators Award',
    src: '/assets/logos/creator%20award%20logo.webp',
    width: 960,
    height: 960,
  },
  {
    id: 'daisy-delight-cafe-and-restaurant',
    name: 'Daisy Delight Cafe & Restaurant',
    src: '/assets/logos/daisy%20delight%20logo.webp',
    width: 960,
    height: 960,
  },
  {
    id: 'ayodhya-mahotsav',
    name: 'Ayodhya Mahotsav',
    src: '/assets/logos/IMG_2400.webp',
    width: 960,
    height: 960,
  },
  {
    id: 'uttar-pradesh-tourism',
    name: 'Uttar Pradesh Tourism',
    src: '/assets/logos/uptourism%20logo.webp',
    width: 790,
    height: 294,
  },
  {
    id: 'yuvi-creations',
    name: 'Yuvi Creations',
    src: '/assets/logos/yuvi%20creatipn%20logo.webp',
    width: 960,
    height: 685,
  },
] as const;
