import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Api, type Offer, type Session, type Summary } from '../../shared/api.ts';
import { makeGoals, sides, type Side } from '../../shared/domain.ts';
import { newId } from './id.ts';
import { loadScript } from './imports.ts';
import { Uploader } from './uploader.tsx';
import { Review } from './review.tsx';
import './styles.css';

export const api = new Api();
const path = location.pathname.split('/').filter(Boolean);

export function describe(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

export function Brand() {
  return (
    <a href="/" className="brand">
      <span className="brand-mark" aria-hidden="true">
        ◇
      </span>{' '}
      Wedding Shortlist
    </a>
  );
}

function Shell({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <>
      <header className="top">
        <Brand />
        {label && <span>{label}</span>}
      </header>
      <main>{children}</main>
    </>
  );
}

function Auth({ done }: { done: (session: Session) => void }) {
  const [create, setCreate] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const { member } = await api.auth(
        String(values.get('email')),
        String(values.get('password')),
        String(values.get('name') || ''),
        create,
      );
      done(member);
    } catch (error) {
      setError(describe(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell label="Laptop companion">
      <section className="landing">
        <div className="welcome">
          <span className="eyebrow">YOUR WEDDING ALBUM</span>
          <h1>
            Choose the photos
            <br />
            you’ll keep.
          </h1>
          <p>
            Import from your laptop, choose with family and send one approved selection to your
            photographer.
          </p>
        </div>
        <form className="panel auth" onSubmit={submit}>
          <h2>{create ? 'Create your account' : 'Sign in'}</h2>
          {create && (
            <label>
              Your name
              <input name="name" autoComplete="name" required maxLength={60} />
            </label>
          )}
          <label>
            Email
            <input name="email" type="email" autoComplete="email" required />
          </label>
          <label>
            Password
            <input
              name="password"
              type="password"
              minLength={10}
              maxLength={128}
              autoComplete={create ? 'new-password' : 'current-password'}
              required
            />
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="primary" disabled={busy}>
            {busy ? 'Opening…' : create ? 'Create account' : 'Sign in'}
          </button>
          <button
            type="button"
            className="quiet"
            onClick={() => {
              setCreate(!create);
              setError('');
            }}
          >
            {create ? 'Already have an account? Sign in' : 'New here? Create an account'}
          </button>
        </form>
      </section>
    </Shell>
  );
}

function Invite({ code }: { code: string }) {
  const [side, setSide] = useState<Side | ''>('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!side || busy) return;
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const result = await api.join(code, String(values.get('pin')), String(values.get('name')), side);
      location.assign('/review/' + result.album);
    } catch (error) {
      setError(describe(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Shell label="Family invitation">
      <form className="panel guest-form" onSubmit={join}>
        <span className="eyebrow">YOU’RE INVITED</span>
        <h1>Choose together</h1>
        <p>Enter the four-digit PIN from the organiser.</p>
        <label>
          Your name
          <input
            name="name"
            placeholder="e.g. Anjali"
            autoComplete="given-name"
            maxLength={60}
            required
          />
        </label>
        <fieldset>
          <legend>Which side are you on?</legend>
          <div className="choices">
            {sides.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={value === side}
                onClick={() => setSide(value)}
              >
                {value}
              </button>
            ))}
          </div>
        </fieldset>
        <label>
          Album PIN
          <input
            name="pin"
            inputMode="numeric"
            placeholder="0000"
            autoComplete="off"
            pattern="[0-9]{4}"
            maxLength={4}
            required
          />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="primary" disabled={busy || !side}>
          {busy ? 'Opening album…' : 'Open album'}
        </button>
      </form>
    </Shell>
  );
}

function PhotographerInquiry({ code }: { code: string }) {
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await api.request('/photographer/' + encodeURIComponent(code), 'POST', {
        email: fields.get('email'),
        message: fields.get('message'),
      });
      setSent(true);
    } catch (error) {
      setError(describe(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Shell label="Photographer handoff">
      <form className="panel guest-form" onSubmit={send}>
        <h1>For photographers</h1>
        {sent ? (
          <p role="status">Your inquiry has been received.</p>
        ) : (
          <>
            <p>Leave your email if you’d like to use Wedding Shortlist with your clients.</p>
            <label>
              Email
              <input name="email" type="email" autoComplete="email" maxLength={254} required />
            </label>
            <label>
              Message <span className="muted">Optional</span>
              <textarea name="message" rows={4} maxLength={1000} />
            </label>
            <button className="primary" disabled={busy}>
              Send inquiry
            </button>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
          </>
        )}
      </form>
    </Shell>
  );
}

function Dashboard({ session }: { session: Session }) {
  const [albums, setAlbums] = useState<Summary[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api
      .albums()
      .then(setAlbums)
      .catch((e) => setError(describe(e)));
  }, []);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const fields = new FormData(event.currentTarget);
    try {
      const row = await api.create(
        newId(),
        String(fields.get('title')),
        makeGoals(Number(fields.get('target'))),
      );
      location.assign('/album/' + row.id);
    } catch (error) {
      setError(describe(error));
      setBusy(false);
    }
  }
  return (
    <Shell label="Laptop companion">
      <div className="title-line">
        <div>
          <span className="eyebrow">YOUR WEDDINGS</span>
          <h1>Albums</h1>
        </div>
        <button
          className="quiet"
          onClick={() =>
            void api
              .logout()
              .then(() => location.reload())
              .catch((e) => setError(describe(e)))
          }
        >
          Sign out
        </button>
      </div>
      <div className="dashboard">
        <section className="stack" aria-label="Your albums">
          {albums.length === 0 && <p className="empty">Your shared weddings will appear here.</p>}
          {albums.map((album) => (
            <a key={album.id} className="panel album-card" href={'/album/' + album.id}>
              <span className="album-icon" aria-hidden="true">
                ◇
              </span>
              <span>
                <strong>{album.title}</strong>
                <small>{album.paid ? album.photos + ' photo previews' : 'Awaiting checkout'}</small>
              </span>
              <span aria-hidden="true">↗</span>
            </a>
          ))}
        </section>
        <form className="panel stack" onSubmit={create}>
          <h2>New shared album</h2>
          <label>
            Album name
            <input name="title" placeholder="e.g. Our wedding" required maxLength={80} />
          </label>
          <label>
            Main album goal
            <input name="target" type="number" min={1} max={100000} defaultValue={150} required />
          </label>
          <button className="primary" disabled={busy}>
            {busy ? 'Creating…' : 'Create album'}
          </button>
          <p className="muted">Signed in as {session.name}</p>
        </form>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </Shell>
  );
}

type RazorResult = {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
};
type RazorConstructor = new (options: {
  key: string;
  amount: number;
  currency: string;
  order_id: string;
  name: string;
  handler: (value: RazorResult) => void;
  modal: { ondismiss: () => void };
}) => { open: () => void };

function Purchase({
  summary,
  offer,
  paid,
}: {
  summary: Summary;
  offer: Offer;
  paid: (value: Summary) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<object | null>(null);
  const beforeBuy = new Date();
  beforeBuy.setDate(1);
  beforeBuy.setMonth(beforeBuy.getMonth() + offer.months);
  beforeBuy.setDate(
    Math.min(
      new Date().getDate(),
      new Date(beforeBuy.getFullYear(), beforeBuy.getMonth() + 1, 0).getDate(),
    ),
  );
  const confirm = async (details: object) => {
    setReceipt(details);
    paid(await api.confirmPayment(summary.id, details));
    setReceipt(null);
    sessionStorage.removeItem('wedding-payment-' + summary.id);
  };
  useEffect(() => {
    const checkout = new URLSearchParams(location.search).get('checkout');
    const stored = sessionStorage.getItem('wedding-payment-' + summary.id);
    const details = checkout
      ? { kind: 'stripe', checkout }
      : stored
        ? (JSON.parse(stored) as object)
        : null;
    if (details) {
      setBusy(true);
      void api
        .confirmPayment(summary.id, details)
        .then(paid)
        .catch((e) => {
          setReceipt(details);
          setError(describe(e));
        })
        .finally(() => setBusy(false));
    }
  }, [paid, summary.id]);

  async function start(market: 'india' | 'global' | 'test') {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (market === 'test') {
        paid(await api.testPurchase(summary.id));
        return;
      }
      const order = await api.checkout(summary.id, market);
      if (order.kind === 'stripe') {
        location.assign(order.url);
        return;
      }
      await loadScript('https://checkout.razorpay.com/v1/checkout.js');
      const Razorpay = (window as unknown as { Razorpay: RazorConstructor }).Razorpay;
      const payment = await new Promise<RazorResult | null>((resolve) => {
        new Razorpay({
          key: order.key,
          amount: order.amount,
          currency: 'INR',
          order_id: order.order,
          name: 'Wedding Shortlist',
          handler: resolve,
          modal: { ondismiss: () => resolve(null) },
        }).open();
      });
      if (!payment) return;
      const details = {
        kind: 'razorpay',
        order: payment.razorpay_order_id,
        payment: payment.razorpay_payment_id,
        signature: payment.razorpay_signature,
      };
      sessionStorage.setItem('wedding-payment-' + summary.id, JSON.stringify(details));
      await confirm(details);
    } catch (error) {
      setError(describe(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel purchase">
      <span className="eyebrow">CHOOSE TOGETHER</span>
      <h2>Activate your shared album</h2>
      <p>
        One purchase for this wedding. Up to {offer.photoLimit.toLocaleString()} photos and{' '}
        {offer.months} months of preview hosting.
      </p>
      <p className="muted">
        Face data is deleted at expiry, estimated{' '}
        {beforeBuy.toLocaleDateString(undefined, { dateStyle: 'long' })} if you activate today.
      </p>
      <div className="choices">
        <button className="primary" disabled={busy || !offer.india} onClick={() => void start('india')}>
          ₹999 · UPI or card
        </button>
        <button disabled={busy || !offer.global} onClick={() => void start('global')}>
          $29 · Card
        </button>
        {offer.testCheckout && (
          <button disabled={busy} onClick={() => void start('test')}>
            Activate test album
          </button>
        )}
      </div>
      {receipt && (
        <button
          disabled={busy}
          onClick={() => void confirm(receipt).catch((e) => setError(describe(e)))}
        >
          Retry confirmation
        </button>
      )}
      {!offer.india && !offer.global && !offer.testCheckout && (
        <p className="muted">Checkout is awaiting configuration.</p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function OwnerAlbum({ session, id }: { session: Session; id: string }) {
  const [summary, setSummary] = useState<Summary>();
  const [offer, setOffer] = useState<Offer>();
  const [error, setError] = useState('');
  useEffect(() => {
    Promise.all([api.albums(), api.offer()])
      .then(([albums, offer]) => {
        const item = albums.find((a) => a.id === id);
        if (!item) throw new Error('This wedding is unavailable for your account.');
        setSummary(item);
        setOffer(offer);
      })
      .catch((e) => setError(describe(e)));
  }, [id]);
  return (
    <Shell label="Organiser workspace">
      <a className="back-link" href="/">
        ← Albums
      </a>
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : !summary || !offer ? (
        <p>Opening album…</p>
      ) : (
        <>
          <div className="title-line">
            <div>
              <span className="eyebrow">SHARED WEDDING</span>
              <h1>{summary.title}</h1>
            </div>
            {summary.paid && (
              <a className="button primary" href={'/review/' + id}>
                Open photo review ↗
              </a>
            )}
          </div>
          {summary.paid ? (
            <Uploader api={api} album={summary} offer={offer} session={session} />
          ) : (
            <Purchase summary={summary} offer={offer} paid={setSummary} />
          )}
        </>
      )}
    </Shell>
  );
}

function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  useEffect(() => {
    if (path[0] === 'invite' || path[0] === 'photographer') return;
    const suffix = path[0] === 'review' ? '?album=' + encodeURIComponent(path[1] || '') : '';
    api
      .request<Session>('/me' + suffix)
      .then(setSession)
      .catch(() => setSession(null));
  }, []);
  if (path[0] === 'invite') return <Invite code={path[1] || ''} />;
  if (path[0] === 'photographer') return <PhotographerInquiry code={path[1] || ''} />;
  if (session === undefined)
    return (
      <Shell>
        <p>Opening Wedding Shortlist…</p>
      </Shell>
    );
  if (path[0] === 'review' && path[1]) {
    return (
      <Shell label="Photo review">
        {session ? (
          <Review api={api} id={path[1]} session={session} />
        ) : (
          <p className="panel">Reopen your invitation to access this album.</p>
        )}
      </Shell>
    );
  }
  if (!session) return <Auth done={setSession} />;
  if (path[0] === 'album' && path[1]) return <OwnerAlbum session={session} id={path[1]} />;
  return <Dashboard session={session} />;
}

createRoot(document.getElementById('root')!).render(<App />);
