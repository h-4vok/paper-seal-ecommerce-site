import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

const text = z.string().min(1);
const lines = z
  .string()
  .min(1)
  .transform((value) => value.split('\n'));
const navigation = z.object({
  primaryLabel: text,
  items: z.array(z.object({ href: z.string().startsWith('/'), key: text, label: text })).min(1),
  cart: z.object({
    label: text,
    countLabel: text,
  }),
  openMenu: text,
  closeMenu: text,
  explore: text,
  mobileLabel: text,
  mobileIntro: text,
});
const sharedSchema = z.object({
  skipLink: text,
  brand: z.object({
    name: text,
    region: text,
    market: text,
    homeAriaLabel: text,
    descriptor: text,
    headerNote: lines,
  }),
  navigation,
  footer: z.object({
    eyebrow: text,
    statement: lines,
    explore: text,
    allArtworks: text,
    ourStory: text,
    commissions: text,
    goodToKnow: text,
    delivery: text,
    returns: text,
    contact: text,
    socialMedia: text,
    whatsapp: text,
    instagram: text,
    facebook: text,
    smallPrint: text,
    privacy: text,
    terms: text,
    copyright: text,
    strapline: text,
  }),
});
const homeSchema = z.object({
  seo: z.object({ title: text, description: text }),
  hero: z.object({
    eyebrow: text,
    heading: text,
    intro: text,
    cta: text,
    imageAlt: text,
    caption: text,
    note: text,
  }),
  promise: z.object({
    label: text,
    items: z.array(z.object({ icon: text, heading: text, body: text })).length(4),
  }),
  manifesto: z.object({
    eyebrow: text,
    heading: text,
    paragraphs: z.array(text).length(2),
    stamp: text,
  }),
  paperQuality: z.object({
    eyebrow: text,
    heading: text,
    body: text,
    attributes: z.array(text).length(3),
    carouselLabel: text,
    previousImage: text,
    nextImage: text,
    selectImage: text,
    images: z.array(z.object({ alt: text })).length(3),
    cta: text,
  }),
  collection: z.object({
    eyebrow: text,
    heading: lines,
    intro: text,
    view: text,
    beachHuts: text,
    harbour: text,
    place: text,
  }),
  browse: z.object({ eyebrow: text, heading: lines, cta: text, annotation: lines }),
  process: z.object({
    eyebrow: text,
    heading: text,
    body: text,
    cta: text,
    steps: z.array(z.object({ number: text, heading: text, body: text })).length(3),
  }),
});
const catalogueSchema = z.object({
  seo: z.object({ title: text, description: text }),
  aside: z.object({
    sealName: text,
    label: text,
    all: text,
    softLaunch: text,
    place: text,
    eyebrow: lines,
    quote: text,
    sealLines: z.array(text).length(3),
  }),
  intro: z.object({ heading: text, eyebrow: text, copy: text }),
  controls: z.object({
    familyGroupLabel: text,
    artworksLabel: text,
    greetingCardsLabel: text,
    selectedLabel: text,
    searchLabel: text,
    searchPlaceholder: text,
    placeLabel: text,
    allPlaces: text,
    availabilityLabel: text,
    availabilityBadge: text,
    availabilityNote: text,
    sortLabel: text,
    newest: text,
    title: text,
  }),
  results: z.object({
    label: text,
    countLabel: text,
    cardLink: text,
    greetingCardLink: text,
    greetingCardLabel: text,
    emptyEyebrow: text,
    emptyHeading: text,
    reset: text,
    otherFamilyInvite: text,
    otherFamilyAction: text,
  }),
});
const commissionsSchema = z.object({
  seo: z.object({ title: text, description: text }),
  eyebrow: text,
  heading: text,
  intro: text,
  galleryLabel: text,
  contact: z.object({
    linksLabel: text,
    actions: z.object({ whatsapp: text, instagram: text }),
    top: z.object({ eyebrow: text, heading: text, copy: text }),
    bottom: z.object({ eyebrow: text, heading: text, copy: text }),
  }),
});
const collabsSchema = z.object({
  seo: z.object({ title: text, description: text }),
  eyebrow: text,
  heading: text,
  intro: text,
  galleryLabel: text,
  filmLabel: text,
  filmDescription: text,
  watchFilm: text,
  openImage: text,
  closeImage: text,
  mapLink: text,
  contact: z.object({
    linksLabel: text,
    actions: z.object({ whatsapp: text, instagram: text }),
    top: z.object({ eyebrow: text, heading: text, copy: text }),
    bottom: z.object({ eyebrow: text, heading: text, copy: text }),
  }),
  partnerWebsite: text,
  partnerInstagram: text,
  stayWithPartner: text,
  uniqueWorksHeading: text,
  uniqueWorksNote: text,
});
const cartSchema = z.object({
  seo: z.object({ title: text, description: text }),
  header: z.object({ eyebrow: text, heading: text }),
  empty: z.object({ title: text, copy: text, browse: text }),
  noScript: text,
  line: z.object({
    quantity: text,
    decrease: text,
    increase: text,
    remove: text,
    removeLabel: text,
    soldOut: text,
    notEnough: text,
    left: text,
  }),
  summary: z.object({
    heading: text,
    products: text,
    delivery: text,
    free: text,
    total: text,
    freeDeliveryHint: text,
    pay: text,
    opening: text,
    note: text,
  }),
  messages: z.object({
    updated: text,
    limit: text,
    notSaved: text,
    closed: text,
    sold_out: text,
    prices_changed: text,
    already_paid: text,
    invalid_cart: text,
    try_later: text,
    confirmHuman: text,
  }),
  help: z.object({ beforeEmail: text, afterEmail: text, whatsapp: text, afterWhatsapp: text }),
  confirmed: z.object({
    title: text,
    description: text,
    heading: text,
    number: text,
    next: text,
    browse: text,
  }),
  scene: z.object({ label: text, alt: text, script: text, copy: text }),
});
const productSchema = z.object({
  purchase: z.object({
    added: text,
    viewCart: text,
    soldOut: text,
    left: text,
    limit: text,
    notSaved: text,
  }),
  labels: z.object({
    addToCart: text,
    selectSizeCta: text,
    selectSizePrompt: text,
    unselectedPrice: text,
    breadcrumb: text,
    breadcrumbLink: text,
    gallery: text,
    openImage: text,
    previousImage: text,
    nextImage: text,
    chooseGalleryImage: text,
    showImage: text,
    placeSuffix: text,
    size: text,
    framing: text,
    selectionSuffix: text,
    shareGroup: text,
    share: text,
    copyLink: text,
    linkCopied: text,
    shareOpened: text,
    printSizes: text,
    printSizesValue: text,
    presentation: text,
    presentationValue: text,
    ordering: text,
    orderingValue: text,
    delivery: text,
    returns: text,
    lightbox: text,
  }),
  sizes: z.array(z.object({ id: text, label: text, dimensions: text })).length(3),
  framing: z.array(z.object({ id: text, label: text, detail: text })).length(2),
  greetingCard: z.object({
    breadcrumb: text,
    gallery: text,
    perspective: text,
    front: text,
    back: text,
    frontAlt: text,
    backAlt: text,
    previous: text,
    next: text,
    chooseImage: text,
    showImage: text,
    closedSize: text,
    included: text,
    addToCart: text,
  }),
});
const institutionalSchema = z.object({
  statusLabel: text,
  noticeLabel: text,
  notice: text,
  next: z.object({ eyebrow: text, copy: text, browse: text }),
  pages: z
    .array(
      z.object({
        slug: text,
        eyebrow: text,
        heading: text,
        description: text,
        status: text.optional(),
        indexable: z.boolean(),
        sections: z
          .array(z.object({ id: text.optional(), heading: text, paragraphs: z.array(text).min(1) }))
          .min(1),
      }),
    )
    .min(1),
});
const placeholderSchema = z.object({ status: text, home: text });
const storiesSchema = z.record(z.string(), text);
export const copySchemas = {
  shared: sharedSchema,
  home: homeSchema,
  catalogue: catalogueSchema,
  commissions: commissionsSchema,
  collabs: collabsSchema,
  cart: cartSchema,
  product: productSchema,
  institutional: institutionalSchema,
  placeholder: placeholderSchema,
  stories: storiesSchema,
} as const;
const schemas = copySchemas;
const root = join(process.cwd(), 'content', 'copy');

export function validateCopyFiles(files: string[]) {
  const expected = new Set(Object.keys(schemas));
  const actual = new Set(files.map((file) => file.replace(/\.yaml$/, '')));
  const missing = [...expected].filter((key) => !actual.has(key));
  const unknown = [...actual].filter((key) => !expected.has(key));
  if (missing.length > 0) throw new Error(`Missing copy YAML files: ${missing.join(', ')}`);
  if (unknown.length > 0) throw new Error(`Unknown copy YAML files: ${unknown.join(', ')}`);
}

export function loadCopy(locale = 'en-GB') {
  const directory = join(root, locale);
  if (
    !readdirSync(root, { withFileTypes: true }).some(
      (entry) => entry.isDirectory() && entry.name === locale,
    )
  )
    throw new Error(`Unknown copy locale: ${locale}`);
  const files = readdirSync(directory)
    .filter((file) => file.endsWith('.yaml'))
    .sort();
  validateCopyFiles(files);
  return Object.fromEntries(
    files.map((file) => {
      const key = file.replace(/\.yaml$/, '') as keyof typeof schemas;
      const parsed = parse(readFileSync(join(directory, file), 'utf8'));
      return [key, schemas[key].parse(parsed)];
    }),
  ) as { [K in keyof typeof schemas]: z.infer<(typeof schemas)[K]> };
}

export const copy = loadCopy();
export type Copy = ReturnType<typeof loadCopy>;

export function copyText(value: string, variables: Record<string, string | number> = {}) {
  return value.replace(/\{(\w+)\}/g, (_, key: string) => String(variables[key] ?? `{${key}}`));
}

export function copyLines(value: string) {
  return value.split('\n');
}
