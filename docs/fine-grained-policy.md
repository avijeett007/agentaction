# Fine-grained policy — design

Today the unit of policy is the **tool**. This document proposes making it the
**call**, and draws the data boundary that constrains how far that can go.

It is the design behind [roadmap.md](roadmap.md) items 4.1 ("rules on argument
values") and 4.2 ("conditional windows"). The roadmap says *what* and *why*;
this says *how*, and what it costs. Nothing here is built.

---

## 1. What "coarse-grained" means, precisely

Two places, and they are not equally bad.

### 1.1 Rules are per tool, not per call

A `Policy` row is `(subject, resourceKey, enabled)`. It can say "ask before any
Gmail send". It cannot say "ask before sending outside our domain" or "ask above
£500". Every call to a gated tool is treated identically, so the only tuning
available is on/off — and an operator who wants the rule to fire on the 1% of
risky calls has to accept it firing on the other 99% too.

That is the classic route to approval fatigue: the control is real, but its
precision is zero, so people learn to tap through it.

### 1.2 Grants are argument-blind, which is the sharper edge

`Grant` is `(subjectId, resourceKey, expiresAt)` — see
[schema.prisma](../server/prisma/schema.prisma). There is **no argument binding
on it at all**.

A live grant is the first precedence check in
[`decide()`](../server/src/services/policy.ts), and the gateway returns before
it even computes a hash. So:

> Approve *"email patient@example.com about their appointment"* with "don't ask
> again for 1 hour", and for that hour the agent may send **any** email to
> **anyone** through that tool, unasked. If the rule that matched was a wildcard
> (`gmail/*`), the grant covers **every** Gmail tool.

The single-call path does not have this problem. A claim is matched on
`(account, tool, argsHash)`, so changing one character of the payload finds no
approval and raises a fresh one. The binding exists — the window simply steps
around it.

**The gap that matters is between what the phone showed and what it granted.**
The screen displays one specific call; the tap grants the whole tool. Closing
that is the core of this design.

---

## 2. The data boundary

Fine-grained policy is a question about *what the server is allowed to know*, so
the boundary has to be settled first.

```mermaid
flowchart LR
  A["<b>AI agent</b><br/>tool call"] --> GW

  subgraph GW["<b>MCP gateway</b> — sees everything"]
    direction TB
    G1["full arguments<br/><i>body, attachments, tokens</i>"]
    G2["argsHash = sha256(canonical args)"]
    G3["fields — ≤6 telling args, ≤200 chars,<br/>credential-named keys → (hidden)"]
    G1 --> G2
    G1 --> G3
  end

  GW -->|"hash + fields only"| SRV

  subgraph SRV["<b>AgentAction server</b> — the approval record"]
    direction TB
    S1["argsHash <i>(opaque, irreversible)</i>"]
    S2["fields <i>(label + value, as sent)</i>"]
    S3["resourceKey · title · actorLabel · code"]
    S4["public keys only"]
  end

  SRV -->|"push + fields"| PH

  subgraph PH["<b>Phone</b>"]
    direction TB
    P1["fields, title, code"]
    P2["private keys — never leave the device"]
  end

  PH -->|"Ed25519 signature"| SRV
  SRV -->|"webhook: status + argsHash"| GW
  GW -->|"runs the call"| EXT["the real API"]
```

### What the server holds, exactly

| Held | Not held |
|---|---|
| `argsHash` — SHA-256 of **all** canonical arguments. One-way. | The arguments themselves. |
| `fields` — the display rows the gateway chose. **These contain real values.** | Anything the gateway did not put in those rows. |
| `title`, `resourceKey`, `actorLabel`, 4-digit `code`, timestamps, status | The tool's response, or whether it succeeded. |
| `externalId` — the integrator's own id for the account (a pseudonym) | The end customer's identity, beyond whatever the integrator put in `label`. |
| Ed25519 **public** halves for each device | Either private key. Both are generated and kept on the phone. |

### The honest caveat

**"The server never sees your arguments" is not quite true, and the difference
matters for this design.** It sees whatever the gateway put in `fields`, and in
the README's own worked example that is `patient@example.com`.

What protects that today is entirely gateway-side, and is therefore a property
of *your* gateway rather than of this server. The reference gateway sends at
most 6 fields, truncates values to 200 characters, and replaces keys matching
`/(token|secret|password|api_key|auth|credential|private_key|otp|pin)/` with
`(hidden)`. Three things follow:

- Redaction is by **key name**. A secret sitting in a value under an innocent key
  (`body: "your temporary password is …"`) reaches the server unredacted.
- The limits are the gateway's, not the server's. The schema accepts **50 fields
  of 8,000 characters**, so a different integrator is far more exposing.
- `sensitive: true` is accepted on a field and currently only signals intent —
  it does not change storage.

None of this is a reason to add fine-grained policy or to skip it. It is the
map: the server is a **display-and-decision** store, not a zero-knowledge one,
and a design that pretends otherwise will be wrong about its own guarantees.

---

## 3. The proposal

Three pieces. Each is additive, and each is useless alone.

### 3.1 Facets — a vocabulary the server may reason about

A **facet** is a typed, low-cardinality projection of the arguments, produced by
the gateway alongside the hash.

```jsonc
// gmail/GMAIL_SEND_EMAIL
{ "recipient_domain": "example.com", "recipient_count": 1, "has_attachment": false }

// stripe/CREATE_PAYMENT
{ "amount_minor": 499900, "currency": "GBP", "destination": "acct_1A2B" }
```

Deliberate restrictions, all enforced server-side:

- **Scalars only** — string, number, boolean. No objects, no arrays.
- **At most 8 per call**; keys ≤ 40 chars, string values ≤ 100 chars.
- **Declared per `resourceKey`** in a facet schema the tenant registers, so an
  undeclared or mistyped facet is rejected rather than silently ignored.
- **Never free text.** No body, no subject line. Prose belongs in `fields`,
  which is the display channel and already the more exposing one.

The split is the point: **`fields` are for showing a person; facets are for
deciding.** Today only `fields` exist, and they are unusable for comparison —
humanised, reordered, truncated. Trying to write rules against them would be the
wrong move dressed as the cheap one.

Facets *widen* what the server knows. That is the trade: fine-grained decisions
need structure, and structure is knowledge. The restrictions above are what keep
the widening bounded and auditable, and a tenant that sends none keeps exactly
today's privacy posture.

### 3.2 Constraints — a predicate language small enough to read

```jsonc
[ { "facet": "amount_minor", "op": "lte", "value": 500000 },
  { "facet": "currency",     "op": "eq",  "value": "GBP" } ]
```

Operators: `eq`, `neq`, `lt`, `lte`, `gt`, `gte`, `in`. Terms are joined by
**AND only** — no OR, no nesting, no arithmetic.

That is a deliberate ceiling, not an unfinished grammar. Two reasons: a rule
nobody can read at a glance is a rule nobody audits, and **this has to render on
a phone screen in one line**. `OR` is expressible as two rules, which also makes
the audit trail say which one fired.

Stored as JSON rather than a string, so there is no expression parser and no
injection surface.

**A missing facet never satisfies a constraint.** If a rule tests `amount_minor`
and the gateway sent no such facet, the constraint does not match, and the
default is to ask. Fine-grained policy must fail towards the human.

### 3.3 Scoped grants — the actual fix

`Grant` gains `constraintJson`, `maxUses` and `uses`. The grant is created from
the approved call's own facets, narrowed to what the person chose, and
`decide()` evaluates it against **this** call's facets rather than the tool name
alone.

The phone stops offering a duration and starts offering a **scope**:

```
  Send email via Gmail
  To: patient@example.com

  [ Just this once ]
  [ For 1 hour — emails to example.com ]      ← narrow: {recipient_domain eq "example.com"}
  [ For 1 hour — any email ]                  ← today's behaviour, now stated out loud
```

The constraint must be **inside the signature**, for exactly the reason
`windowSec` already is (see the note on `decisionMessage` in
[crypto.ts](../server/src/lib/crypto.ts)): if the scope travelled beside the
signature, anything able to rewrite the request in flight could widen a
one-recipient grant into a blanket one without touching a signed byte. So the
message becomes `agentaction.decision.v3` with a `constraintHash` line, and v2
decisions stop verifying — an older phone fails closed rather than silently
receiving a wider grant than its screen promised.

`maxUses` closes the other half: a constraint permitting a £4,999 payment
permits it twenty times. A count is a crude cap but an honest one, and it is one
integer. **Cumulative caps** (£10,000 total across the window, however split)
need per-use accounting and are deliberately out of scope here — a second
increment, once the shape above is real.

---

## 4. Where the code changes

The evaluation seam is already correct: `decide()` in
[policy.ts](../server/src/services/policy.ts) is pure, is the single chokepoint,
and already returns a `reason` the portal and audit trail render. Everything
below hangs off it.

| Layer | Change |
|---|---|
| Schema | `Policy.constraintJson?` · `Grant.constraintJson?` `.maxUses?` `.uses` · `ApprovalRequest.facetsJson?` · new `FacetSchema` per tenant + resourceKey |
| `decide()` | Takes `facets`. A constrained rule applies only if satisfied. Grants evaluated against facets, not just key. Among equal keys, **constrained beats unconstrained** — a carve-out is more deliberate than a blanket. |
| API | `facets` optional on `/v1/policies/evaluate`, `/v1/requests`, `/v1/requests/claim`; `constraint` on the device decision |
| Crypto | `decisionMessage` → v3, with `constraintHash` |
| Gateway | Per-tool facet extractors; send facets wherever it sends `argsHash` |
| Phone | Scope chooser instead of duration chooser; render a constraint as one line of English |
| Portal | Constraint editor — the hard part is making it legible, not making it work |

**Migration is additive throughout.** No facets sent → today's behaviour,
exactly. No constraint on a rule → applies to every call, as now. Existing
grants have no constraint → read as "any arguments", so nothing in flight
changes meaning. The only decision that needs a product answer is which scope
the phone should preselect; the safe default is the narrowest.

---

## 5. What this does not fix

Worth stating plainly, because a fine-grained policy engine invites the belief
that the problem is solved.

- **Facets are gateway-supplied.** A dishonest or compromised gateway can lie
  about them, exactly as it can already lie about `fields` and `argsHash`. This
  adds no new trust assumption, but it does raise the reward for breaking one:
  today a lie changes what a person *sees*; afterwards it can also buy a way
  past a constraint. The mitigation is not cryptographic — the gateway is the
  thing you are protecting *with*, not *from* — and a customer who cannot accept
  that should run their own.
- **`fields` and `argsHash` are still unlinked.** The server cannot tell that the
  displayed "£5 to Alice" describes the same call the hash commits to.
- **An agent can still shape its calls to fit.** Anything that discovers the
  permitted envelope can drive everything through it. Caps and sampling limit the
  damage; nothing removes it.
- **Narrow does not mean safe.** A tight constraint on an irreversible action is
  still an irreversible action.

---

## 6. Sequencing

1. Facet schema, plumbing and `decide()` support — no user-visible change.
2. Constraints on **rules** (§3.2) — the operator-facing half, portal editor included.
3. Scoped grants (§3.3) — schema, v3 signature, phone scope chooser. **Highest value: it is the one that closes a live gap rather than adding a capability.**
4. `maxUses`, then cumulative caps.

An argument for inverting 2 and 3: step 3 fixes something that is wrong today,
while step 2 adds something that is merely missing. Step 2 is first here only
because it exercises facets end to end on a path where being wrong is cheap.
