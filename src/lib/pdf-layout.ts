/**
 * Layout and texts for the PDF a recipient saves from the 「鼓勵我的那道光」 page.
 * "{name}" = the recipient's name, "{count}" = number of messages.
 */
export const PDF_TEXT = {
  /** Top-left of every page. */
  headerLeft: "「佛青30．點亮心光」2026年中華佛光青年團員大會｜向光前行",
  /** Bottom-centre of every page. */
  footerCenter: "願彼此成為站在光裡的人，點亮自己，也照亮世界",
  /** Left of the message area (above the notes). */
  title: "{name}，這是屬於你的那道光",
  /** Right of the message area. */
  count: "共 {count} 則",
  /** File name suggested when saving (the browser adds .pdf). */
  fileName: "{name}_這是屬於你的那道光",
};

export const PDF_STYLE = {
  /** Logo in front of the top-left title (white artwork) — public/pdf/logo.png. */
  logoImage: "/pdf/logo.png",
  /** Top-right image — put the file in public/pdf/. Skipped when missing. */
  headerImage: "/pdf/header.png",
  /** Full-page background — put the file in public/pdf/. Skipped when missing. */
  backgroundImage: "/pdf/background.png",
  /** All text: K80 (80% black). */
  textColor: "#58595b",
  /** Header text (top of every page): K0 = white. */
  headerTextColor: "#ffffff",
  /** Title row above the messages: K10 (10% black). */
  titleTextColor: "#e6e7e8",
  /** Pages fill with as many messages as fit; the footer stays at the bottom. */
  /** Message font size. */
  noteFontPt: 12,
  /** Message block: white at about 50% opacity. */
  noteBackground: "rgba(255, 255, 255, 0.5)",
};

export function fill(text: string, vars: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));
}
