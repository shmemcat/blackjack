import { ButtonLink } from "../components/Buttons";
import { PageTitle } from "../components/PageTitle";
import "../styles/about.css";

const CARDS_ORIGIN = import.meta.env.DEV
  ? "http://localhost:3000"
  : "https://cards.shmem.dev";

function SparkleStar() {
  return (
    <svg
      className="sparkle-svg"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 0L14.8 9.2L24 12L14.8 14.8L12 24L9.2 14.8L0 12L9.2 9.2Z" />
    </svg>
  );
}

export function About() {
  return (
    <section className="page">
      <PageTitle title="ABOUT" />

      <div className="page-body">
        <div className="about-content">
          <p className="about-lead">
            <strong>Blackjack</strong> is the fifth parlor table in the{" "}
            <a
              className="link"
              href={`${CARDS_ORIGIN}/`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Cards
            </a>{" "}
            family — designed and crafted by{" "}
            <a
              className="link sparkle-container about-sparkle-name"
              href="https://github.com/shmemcat"
              target="_blank"
              rel="noopener noreferrer"
            >
              shmemcat
              <SparkleStar />
              <SparkleStar />
              <SparkleStar />
              <SparkleStar />
              <SparkleStar />
            </a>{" "}
            for calm, tactile card play without pop-ups, ads, or neon casino
            clutter.
          </p>

          <p>
            Dressed in a warm Velvet Espresso salon palette, every table pays a
            true 3:2 on natural Blackjacks and pairs crisp ivory faces with
            collectible custom card backs. Whether you are practicing basic
            strategy over an afternoon espresso or dealing a lively shoe with
            friends, the table stays focused on the cards.
          </p>

          <p>
            One shared account carries your profile icon, theme preference, and
            achievements across the whole parlor — explore sister games{" "}
            <a
              className="link"
              href={`${CARDS_ORIGIN}/hearts/`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Hearts
            </a>
            ,{" "}
            <a
              className="link"
              href={`${CARDS_ORIGIN}/euchre/`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Euchre
            </a>
            ,{" "}
            <a
              className="link"
              href={`${CARDS_ORIGIN}/golf/`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Golf
            </a>
            , and{" "}
            <a
              className="link"
              href={`${CARDS_ORIGIN}/hand-and-foot/`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Hand &amp; Foot
            </a>{" "}
            from the{" "}
            <a
              className="link"
              href={`${CARDS_ORIGIN}/`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Cards Hub
            </a>
            .
          </p>

          <p>
            Credit for this snazzy lounge music you&rsquo;re listening to
            <br />
            goes to{" "}
            <a
              className="link"
              href="https://pixabay.com/users/alex-morgan-54692529/"
              target="_blank"
              rel="noopener noreferrer"
            >
              Alex Morgan
            </a>{" "}
            and{" "}
            <a
              className="link"
              href="https://pixabay.com/users/casino-vip-music-54275592/"
              target="_blank"
              rel="noopener noreferrer"
            >
              Casino VIP Music
            </a>
            !
          </p>
        </div>

        <div className="about-footer">
          <ButtonLink to="/" label="Home" />
        </div>
      </div>
    </section>
  );
}
