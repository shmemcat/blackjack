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
            Welcome to my <strong>Blackjack</strong> web app! I&rsquo;m{" "}
            <strong>Emily</strong>, aka{" "}
            <strong className="sparkle-container about-sparkle-name">
              shmemcat
              <SparkleStar />
              <SparkleStar />
              <SparkleStar />
              <SparkleStar />
              <SparkleStar />
            </strong>
            .
          </p>

          <p>
            Shoutout to Grant, who got me absolutely hooked on Blackjack. He
            gave me the confidence to play at a table for the first time in
            Vegas and we had a blast. I made this so I could practice for our
            next trip!
          </p>

          <p>
            Blackjack is part of my{" "}
            <a className="link" href={`${CARDS_ORIGIN}/`}>
              Cards
            </a>{" "}
            project, alongside{" "}
            <a className="link" href={`${CARDS_ORIGIN}/hearts/`}>
              Hearts
            </a>
            ,{" "}
            <a className="link" href={`${CARDS_ORIGIN}/euchre/`}>
              Euchre
            </a>
            ,{" "}
            <a className="link" href={`${CARDS_ORIGIN}/golf/`}>
              Golf
            </a>
            , and{" "}
            <a className="link" href={`${CARDS_ORIGIN}/hand-and-foot/`}>
              Hand and Foot
            </a>
            . Find the code on{" "}
            <a
              className="link"
              href="https://github.com/shmemcat/blackjack"
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub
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
