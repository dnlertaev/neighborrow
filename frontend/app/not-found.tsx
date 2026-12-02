// Shown for unknown paths such as /foo. In-app hash routes (#foo) use the NotFound block in page.tsx.
import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function NotFoundPage() {
  return <>
    <header className="site-header"><Link className="logo" href="/" aria-label="Neighborrow home">Neighborrow</Link></header>
    <main className="page">
      <section className="not-found" aria-labelledby="not-found-title">
        <p className="not-found-code" aria-hidden="true">404</p>
        <h1 id="not-found-title">Page not found</h1>
        <p>The address may be mistyped, or the page has moved. Let’s get you back on track.</p>
        <div className="button-row"><Button asChild><Link href="/">Go to home page</Link></Button></div>
      </section>
    </main>
    <footer className="preview-footer">Neighborrow · Borrow, share, help nearby.</footer>
  </>;
}
