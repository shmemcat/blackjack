import { ButtonLink } from "../components/Buttons";
import { PageTitle } from "../components/PageTitle";
import "../styles/home.css";

export function Home() {
  return (
    <section className="page home-page">
      <PageTitle title="BLACKJACK" home />

      <nav className="home-menu" aria-label="Main menu">
        <ButtonLink to="/play" label="Play" />
        <ButtonLink to="/leaderboard" label="Leaderboard" />
        <ButtonLink to="/rules" label="Rules" />
        <ButtonLink to="/about" label="About" />
      </nav>
    </section>
  );
}
