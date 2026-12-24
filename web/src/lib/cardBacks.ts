import type { ThemeMode } from "../context/ThemeContext";

export const DEFAULT_CARD_BACK = "midnight-espresso" as const;

export const CARD_BACKS = [
  {
    id: "midnight-espresso",
    name: "Midnight Espresso",
    tagline: "After-hours cocktail lounge coupe over dark velvet pinstripes.",
  },
  {
    id: "velvet-martini",
    name: "Velvet Martini",
    tagline: "Mirrored Art Deco martini glasses crowned with three golden beans.",
  },
  {
    id: "three-bean-crema",
    name: "Three-Bean Crema",
    tagline: "Top-down cocktail coupe ringed in frothy crema and roasted beans.",
  },
  {
    id: "roasted-bean-lattice",
    name: "Roasted Bean Lattice",
    tagline: "Tailored diamond trellis framing roasted espresso beans.",
  },
  {
    id: "coupe-and-crown",
    name: "Coupe & Crown",
    tagline: "Wide-bowl cocktail coupes flanking a gilded Velvet Espresso crown.",
  },
  {
    id: "crema-swirl",
    name: "Crema Swirl",
    tagline: "Symmetrical barista crema rosette around a three-bean heart.",
  },
  {
    id: "cocktail-shaker",
    name: "Cobbler Shaker",
    tagline: "Fluted 1920s Art Deco cocktail shakers with champagne sparkles.",
  },
  {
    id: "blackjack-21-crown",
    name: "Blackjack 21 Crest",
    tagline: "Mirrored natural Blackjack hands anchored by a gilded 21 crest.",
  },
  {
    id: "roulette-wheel",
    name: "Monte Carlo Roulette",
    tagline: "Sixteen-pocket parlor roulette wheel with a brass turret hub.",
  },
  {
    id: "velvet-dice",
    name: "Salon Dice",
    tagline: "Mirrored precision casino dice orbiting a gilded diamond seal.",
  },
  {
    id: "high-roller-stack",
    name: "High-Roller Chips",
    tagline: "Cascading trio of striped casino clay chips in rosewood and gold.",
  },
  {
    id: "monte-carlo-suits",
    name: "Monte Carlo Suits",
    tagline: "Repeating four-suit parlor tile framed in champagne diamonds.",
  },
  {
    id: "dealer-table-arc",
    name: "Blackjack Felt",
    tagline: "Architectural betting spots and gilded semi-circular table arcs.",
  },
  {
    id: "monarch-filigree",
    name: "Salon Monarch",
    tagline: "Symmetrical scrollwork wrapping mirrored Ace shields and crown.",
  },
  {
    id: "velvet-horseshoe",
    name: "Lucky Horseshoe",
    tagline: "Mirrored gilded horseshoes over pinstripes with a starburst core.",
  },
  {
    id: "crown-crest",
    name: "Crown Crest",
    tagline: "Signature Velvet Espresso medallion with mirrored crowns.",
  },
  {
    id: "natural-21",
    name: "Natural 21",
    tagline: "Art Deco oval cartouche with twin 21 monograms and sunburst spade.",
  },
  {
    id: "house-chip",
    name: "House Chip",
    tagline: "Classic salon clay chip medallion with eight edge spots.",
  },
  {
    id: "royal-fan",
    name: "Royal Fan",
    tagline: "Mirrored three-card salon fans with dusty-rose suits and gold trim.",
  },
  {
    id: "sovereign-ace",
    name: "Sovereign Ace",
    tagline: "Architectural double-spade crest on dark roast velvet.",
  },
  {
    id: "art-deco-fan",
    name: "Art Deco Fan",
    tagline: "1920s Monte Carlo scalloped arches in antique gold.",
  },
  {
    id: "chrysler-sunburst",
    name: "Grand Sunburst",
    tagline: "Stepped Art Deco arches rising into a champagne sunburst.",
  },
  {
    id: "gilded-chevron",
    name: "Gilded Chevron",
    tagline: "Double-line Art Deco chevron weave with an octagonal crest.",
  },
  {
    id: "champagne-lattice",
    name: "Champagne Grille",
    tagline: "Gatsby brass architectural lattice with corner fan flourishes.",
  },
  {
    id: "parlor-chandelier",
    name: "Parlor Chandelier",
    tagline: "Symmetrical tiered pendant arches and crystal drops.",
  },
  {
    id: "espresso-argyle",
    name: "Espresso Argyle",
    tagline: "Tailored cocoa diamond weave stitched in dusty rose.",
  },
  {
    id: "velvet-diamond",
    name: "Velvet Diamond",
    tagline: "Faceted diamond grid with layered lozenge and ivory spade.",
  },
  {
    id: "salon-harlequin",
    name: "Salon Harlequin",
    tagline: "Alternating espresso, mocha, and rosewood harlequin patchwork.",
  },
  {
    id: "mocha-tweed",
    name: "Mocha Basketweave",
    tagline: "Architectural cocoa basketweave with subtle dusty-rose threads.",
  },
  {
    id: "rosewood-tartan",
    name: "Rosewood Tartan",
    tagline: "Clubhouse parlor plaid woven in espresso, blush, and gold.",
  },
  {
    id: "decanter-quatrefoil",
    name: "Cut-Glass Quatrefoil",
    tagline: "Faceted quatrefoil tile inspired by crystal parlor decanters.",
  },
  {
    id: "roast-botanical",
    name: "Roast Botanical",
    tagline: "Four-petal parlor bloom with veined leaves and corner sprigs.",
  },
  {
    id: "pressed-ginkgo",
    name: "Pressed Ginkgo",
    tagline: "Repeating pleated ginkgo fan leaves in dusty rose and gold.",
  },
  {
    id: "parlor-damask",
    name: "Parlor Damask",
    tagline: "Symmetrical salon damask ornament in cocoa, rosewood, and blush.",
  },
  {
    id: "camellia-medallion",
    name: "Camellia Rose",
    tagline: "Layered geometric camellia rosette with curled corner flourishes.",
  },
  {
    id: "espresso-celestial",
    name: "Espresso Celestial",
    tagline: "Velvet night sky with mirrored cream crescents and north star.",
  },
  {
    id: "north-star-compass",
    name: "North Star Compass",
    tagline: "Eight-point champagne and ivory compass rose in a calibrated dial.",
  },
  {
    id: "espresso-pinstripe",
    name: "Espresso Pinstripe",
    tagline: "Tailored dark espresso pinstripes with notched antique-gold trim.",
  },
] as const;

export type CardBackId = (typeof CARD_BACKS)[number]["id"];

export interface CardBackMeta {
  readonly id: CardBackId;
  readonly name: string;
  readonly tagline: string;
}

const VALID_CARD_BACK_IDS = new Set<string>(CARD_BACKS.map((back) => back.id));

export function normalizeCardBack(value: unknown): CardBackId {
  return typeof value === "string" && VALID_CARD_BACK_IDS.has(value)
    ? (value as CardBackId)
    : DEFAULT_CARD_BACK;
}

export function cardBackAsset(value: unknown, theme: ThemeMode): string {
  const id = normalizeCardBack(value);
  return `${import.meta.env.BASE_URL}cards/backs/${id}-${theme}.svg`;
}
