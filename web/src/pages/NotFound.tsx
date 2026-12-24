import { ButtonLink } from "../components/Buttons";
import { Card } from "../components/Card";
import { PageTitle } from "../components/PageTitle";
import "../styles/about.css";

export function NotFound() {
  return (
    <section className="page">
      <PageTitle title="BUST · 404" longTitle />

      <div className="page-body">
        <div className="notfound-card">
          <div className="notfound-hand" aria-label="Bust hand totaling 24">
            <Card
              size="md"
              card={{ id: "nf-1", rank: "10", suit: "spades" }}
            />
            <Card
              size="md"
              card={{ id: "nf-2", rank: "8", suit: "hearts" }}
            />
            <Card
              size="md"
              card={{ id: "nf-3", rank: "6", suit: "diamonds" }}
            />
          </div>

          <span className="notfound-total">Total 24 · Bust</span>

          <h2 className="notfound-headline">
            Over 21 — Page Not in This Shoe
          </h2>
          <p className="notfound-copy">
            The link may have been shuffled out or mistyped. Pull up a fresh
            chair back at the main table.
          </p>

          <ButtonLink to="/" label="Return Home" />
        </div>
      </div>
    </section>
  );
}
