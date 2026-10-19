import { useEffect, useRef, useState } from 'react';

interface Msg {
  role: 'user' | 'model';
  text: string;
}

const SUGGESTIONS = [
  'What does this app actually do?',
  'Is the HRM a neural network?',
  'How does the SAT solver work?',
  'What is Hieromath, honestly?',
  'Does this solve P vs NP?',
];

export default function Chatbot() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([
    {
      role: 'model',
      text: 'Hi — I can explain what\u2019s going on in the HCC Lab: the SAT/TSP solvers, the HRM dynamics, Hieromath directives, proofs, and what this software does and doesn\u2019t claim. What do you want to know?',
    },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Probe the chat endpoint directly; /api/health only exists on the Express dev server.
    // We send a lightweight probe and treat 503 (no key) as disabled, anything else as enabled.
    fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [] }),
    })
      .then(r => {
        if (r.status === 503) setEnabled(false);
        else setEnabled(true);
      })
      .catch(() => setEnabled(true)); // network hiccup — let the real call report it
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, open]);

  async function send(text: string) {
    const clean = text.trim();
    if (!clean || loading) return;
    const next = [...messages, { role: 'user' as const, text: clean }];
    setMessages(next);
    setInput('');
    setLoading(true);
    try {
      const r = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: next.map(m => ({ role: m.role, text: m.text })) }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Request failed');
      setMessages([...next, { role: 'model', text: d.reply }]);
    } catch (e: any) {
      setMessages([...next, { role: 'model', text: `Sorry — I couldn\u2019t reach the explainer service. (${String(e.message || e).slice(0, 120)})` }]);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="chatbot-root">
      {!open && (
        <button className="chatbot-fab" onClick={() => setOpen(true)} title="Ask about the HCC Lab">
          ?
        </button>
      )}
      {open && (
        <div className="chatbot-panel">
          <div className="chatbot-header">
            <strong>HCC Lab Explainer</strong>
            <button className="chatbot-close" onClick={() => setOpen(false)}>×</button>
          </div>
          {enabled === false && (
            <div className="chatbot-disabled">
              The explainer isn&apos;t configured on this server (no API key). The solver workbench itself works fine.
            </div>
          )}
          <div className="chatbot-messages">
            {messages.map((m, i) => (
              <div key={i} className={`chatbot-msg ${m.role}`}>
                <div className="chatbot-bubble">{m.text}</div>
              </div>
            ))}
            {loading && (
              <div className="chatbot-msg model">
                <div className="chatbot-bubble typing">…</div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>
          {messages.length <= 1 && enabled !== false && (
            <div className="chatbot-suggestions">
              {SUGGESTIONS.map(s => (
                <button key={s} onClick={() => send(s)} disabled={loading}>{s}</button>
              ))}
            </div>
          )}
          <div className="chatbot-input-row">
            <input
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') send(input); }}
              placeholder="Ask about the solvers, HRM, proofs…"
              disabled={loading || enabled === false}
            />
            <button onClick={() => send(input)} disabled={loading || !input.trim() || enabled === false}>
              Send
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
