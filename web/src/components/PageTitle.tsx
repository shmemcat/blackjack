import { BlackjackLogo } from "./BlackjackLogo";

export interface PageTitleProps {
  title: string;
  home?: boolean;
  longTitle?: boolean;
}

export function PageTitle({
  title,
  home = false,
  longTitle,
}: PageTitleProps) {
  const isLong = longTitle ?? (!home && title.length > 9);
  return (
    <header className={home ? "page-title page-title-home" : "page-title"}>
      <BlackjackLogo variant="hero" className="page-title-mark" />
      <h1 className={isLong ? "long-title" : undefined}>{title}</h1>
    </header>
  );
}
