type PagePreviewOptions = {
  input: HTMLInputElement;
  /** Where the picture goes. Hidden by CSS on screens too narrow for it. */
  frame: HTMLElement;
  /** href of the page to show first. */
  initial: string;
};

const FADE_MS = 220;

/**
 * Shows a picture of whichever `a[data-search]` link is hovered, focused, or
 * (while searching) first in the results.
 */
export function setupPagePreview({
  input,
  frame,
  initial,
}: PagePreviewOptions) {
  const wide = matchMedia("(min-width: 1024px)");
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const links = [
    ...document.querySelectorAll<HTMLAnchorElement>("a[data-search]"),
  ];

  let current: HTMLAnchorElement | undefined;

  const show = async (link: HTMLAnchorElement | undefined) => {
    if (!link || link === current) return;
    current?.classList.remove("is-shown");
    current = link;
    // Narrow screens have no picture, so nothing to mark or download.
    if (!wide.matches) return;
    link.classList.add("is-shown");

    const src = link.dataset.preview;
    if (!src) {
      frame.replaceChildren();
      return;
    }
    const image = new Image();
    image.alt = "";
    image.src = src;
    try {
      await image.decode();
    } catch {
      return;
    }
    // The pointer may have moved on while this was loading.
    if (current !== link) return;
    frame.append(image);
    if (!reduceMotion.matches) {
      await image.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: FADE_MS,
        easing: "ease-out",
      }).finished;
    }
    while (image.previousSibling) image.previousSibling.remove();
  };

  for (const link of links) {
    link.addEventListener("pointerenter", () => show(link));
    link.addEventListener("focus", () => show(link));
  }
  input.addEventListener("input", () => {
    if (input.value.trim()) {
      show(links.find((link) => !link.parentElement!.hidden));
    }
  });

  const showInitial = () =>
    show(links.find((link) => link.getAttribute("href") === initial));
  showInitial();
  wide.addEventListener("change", () => {
    const link = current;
    current = undefined;
    link?.classList.remove("is-shown");
    show(link);
  });

  // Fetch the rest once the page is idle, so hovering is instant.
  const preload = () => {
    if (!wide.matches) return;
    for (const link of links) {
      const src = link.dataset.preview;
      if (src) new Image().src = src;
    }
  };
  addEventListener("load", () => setTimeout(preload, 800), { once: true });
}
