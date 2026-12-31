import type { StaticImageData } from "next/image";

/** A picture across the whole page, with a framing of its own for phones. It only sets the mood. */
export function Still({ wide, tall, first = false }: { wide: StaticImageData; tall: StaticImageData; first?: boolean }) {
  return (
    <picture className="still">
      <source media="(width < 48rem)" srcSet={tall.src} width={tall.width} height={tall.height} />
      <img
        src={wide.src}
        width={wide.width}
        height={wide.height}
        alt=""
        decoding="async"
        loading={first ? "eager" : "lazy"}
        fetchPriority={first ? "high" : undefined}
      />
    </picture>
  );
}
