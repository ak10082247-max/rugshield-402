import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { parseTransaction } from 'viem';
import { CONFIG, AGENT_CONTINUATION, ENDPOINT_SPECS, ENDPOINT_MAP, type EndpointPriceSpec } from './config.js';
import { scanToken } from './services/simulator.js';
import { scanSolanaToken, SolanaScanError } from './services/solana_scan.js';
import { simulateSolanaToken } from './services/solana_swap_simulation.js';
import {
  tokenScreener,
  holderConcentration,
  walletBalances,
  liquidityLockEvidence,
  smartMoneyOrderflow,
  recentDexTradesAndParticipants,
  crossChainBridgeRisk,
} from './services/evidence.js';
import { readScanInput } from './services/scan_input.js';
import { authenticateKuroxHeaders } from './middleware/kurox_auth.js';

const CDP_FACILITATOR_BASE = 'https://api.cdp.coinbase.com';
const CDP_FACILITATOR_ROUTE = '/platform/v2/x402';
const CDP_FACILITATOR_URL = `${CDP_FACILITATOR_BASE}${CDP_FACILITATOR_ROUTE}`;
const CDP_SOLANA_FEE_PAYER = 'BENrLoUbndxoNMUS5JXApGMtNykLjFXXixMtpDwDR9SP';
const ED25519_PKCS8_PREFIX = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
  0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

type WorkerEnv = {
  FUNNEL_KV?: {
    get(key: string): Promise<string | null>;
    put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
  };
  CDP_API_KEY_ID?: string;
  CDP_API_KEY_SECRET?: string;
  KUROX_SIGNING_SECRET?: string;
  BASE_RPC_URL?: string;
};

function cleanSecret(v?: string): string {
  return typeof v === 'string' ? v.replace(/[\uFEFF\x00-\x20\x7F]+/g, '') : '';
}

function normalizeCdpSecret(v?: string): string {
  if (typeof v !== 'string') return '';
  return v.replace(/[\uFEFF\x00-\x09\x0B-\x1F\x7F]+/g, '').replace(/^["']|["']$/g, '').replace(/\\n/g, '\n').trim();
}

function b64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeB64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(String(b64 || '').replace(/\s+/g, ''));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function createCdpHeaders(env: WorkerEnv, method: string, endpointPath: string): Promise<Record<string, string> | null> {
  const keyId = cleanSecret(env.CDP_API_KEY_ID);
  const secret = normalizeCdpSecret(env.CDP_API_KEY_SECRET);
  if (!keyId || !secret) return null;
  const now = Math.floor(Date.now() / 1000);
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const nonce = Array.from(nonceBytes, (b) => b.toString(16).padStart(2, '0')).join('');

  let alg: string;
  let key: CryptoKey;
  let signParams: any;
  if (secret.includes('PRIVATE KEY') || secret.includes('PRIVATEKEY')) {
    const der = decodeB64(secret.replace(/-----[^-]+-----/g, ''));
    alg = 'ES256';
    key = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    signParams = { name: 'ECDSA', hash: 'SHA-256' };
  } else {
    const rawEd = decodeB64(secret);
    if (rawEd.length !== 64) return null;
    const pkcs8 = new Uint8Array(ED25519_PKCS8_PREFIX.length + 32);
    pkcs8.set(ED25519_PKCS8_PREFIX, 0);
    pkcs8.set(rawEd.subarray(0, 32), ED25519_PKCS8_PREFIX.length);
    alg = 'EdDSA';
    key = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, false, ['sign']);
    signParams = { name: 'Ed25519' };
  }
  const enc = new TextEncoder();
  const fullPath = `${CDP_FACILITATOR_ROUTE}${endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`}`;
  const header = { alg, kid: keyId, typ: 'JWT', nonce };
  const claims = { sub: keyId, iss: 'cdp', nbf: now, iat: now, exp: now + 120, uris: [`${method.toUpperCase()} api.cdp.coinbase.com${fullPath}`] };
  const signingInput = `${b64Url(enc.encode(JSON.stringify(header)))}.${b64Url(enc.encode(JSON.stringify(claims)))}`;
  const sig = await crypto.subtle.sign(signParams, key, enc.encode(signingInput));
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${signingInput}.${b64Url(new Uint8Array(sig))}`,
    'Correlation-Context': 'sdk_version=1.29.0,sdk_language=typescript,source=x402,source_version=2.1.0',
  };
}

function build402Challenge(origin: string, spec: EndpointPriceSpec, msg?: string) {
  const resourceUrl = `${origin}${spec.path}`;
  return {
    x402Version: 2,
    error: msg || `Payment required: ${spec.priceUsd} USDC`,
    resource: { url: resourceUrl, description: spec.description, mimeType: 'application/json' },
    accepts: [
      {
        scheme: 'exact',
        network: `eip155:${CONFIG.chainId}`,
        amount: spec.amountMicroUnits,
        asset: CONFIG.usdcAddress,
        payTo: CONFIG.merchantAddress,
        maxTimeoutSeconds: 300,
        extra: { name: 'USD Coin', version: '2' },
      },
      {
        scheme: 'exact',
        network: CONFIG.solanaNetwork,
        amount: spec.amountMicroUnits,
        asset: CONFIG.solanaUsdcMint,
        payTo: CONFIG.solanaMerchantAddress,
        maxTimeoutSeconds: 300,
        extra: {
          name: 'USD Coin (Solana)',
          version: '2',
          feePayer: CONFIG.solanaFeePayer,
          recipientAta: CONFIG.solanaRecipientAta,
        },
      },
    ],
    extensions: {
      bazaar: {
        discoverable: true,
        info: {
          input: { type: 'http', method: 'POST', bodyType: 'json', body: spec.exampleInput },
          output: { type: 'json', example: spec.outputExample },
        },
        resourceUrl,
      },
    },
  };
}

function response402(c: any, spec: EndpointPriceSpec, msg?: string) {
  const origin = new URL(c.req.url).origin;
  const payload = build402Challenge(origin, spec, msg);
  const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
  c.header('PAYMENT-REQUIRED', b64);
  c.header('X-Payment-Required', b64);
  c.header('X-402-Version', '2');
  c.header('Cache-Control', 'no-store');
  return c.json(payload, 402);
}

async function recordPaidDelivery(env: WorkerEnv, entry: Record<string, unknown>) {
  if (!env.FUNNEL_KV) return;
  try {
    const key = 'rs:paid_deliveries:v1';
    const cur = await env.FUNNEL_KV.get(key);
    const list = cur ? JSON.parse(cur) : [];
    await env.FUNNEL_KV.put(key, JSON.stringify([entry, ...(Array.isArray(list) ? list : [])].slice(0, 100)), { expirationTtl: 90 * 86400 });
  } catch {}
}

const app = new Hono<{ Bindings: WorkerEnv }>();

// CORS + x402 headers + trailing-slash normalization
app.use('*', async (c, next) => {
  c.header('Access-Control-Allow-Origin', '*');
  c.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  c.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, Payment-Authorization, X-API-Key, X-PAYMENT, PAYMENT-SIGNATURE, X-X402-Facilitator, X-Facilitator, MCP-Protocol-Version, Mcp-Session-Id');
  c.header('Access-Control-Expose-Headers', 'WWW-Authenticate, X-PAYMENT, PAYMENT-SIGNATURE, X-402-Version, PAYMENT-REQUIRED, X-Payment-Required, PAYMENT-RESPONSE, Idempotency-Replayed, X-Kurox-Auth, X-Kurox-Tier');
  c.header('X-402-Version', '2');
  if (c.req.method === 'OPTIONS') return c.body(null, 204);
  await next();
});

// Dual-chain x402 V2 payment gate (acquire-before-settle + KV idempotency)
app.use('*', async (c, next) => {
  const path = c.req.path;
  const spec = ENDPOINT_MAP.get(path);
  if (!spec) return next();

  const env = (c.env || {}) as WorkerEnv;
  const kurox = await authenticateKuroxHeaders(c.req.header('authorization'), c.req.header('x-api-key'), env.KUROX_SIGNING_SECRET);
  if (kurox.present && !kurox.valid) {
    return c.json({ status: 'error', error: 'INVALID_API_KEY', message: kurox.error, payment_collected: false }, (kurox.status || 401) as any);
  }
  if (kurox.valid) {
    c.header('X-Kurox-Auth', 'bearer-api-key');
    c.header('X-Kurox-Tier', kurox.payload?.tier || 'api_key');
    return next();
  }

  const paymentHdr = c.req.header('PAYMENT-SIGNATURE') || c.req.header('X-PAYMENT') || c.req.header('payment-signature') || c.req.header('x-payment');
  if (!paymentHdr) return response402(c, spec);

  const reqBody = c.req.method === 'POST' ? await c.req.raw.clone().text().catch(() => '') : '';
  const url = new URL(c.req.url);
  const fingerprint = createHash('sha256').update(`${c.req.method}\n${url.pathname}${url.search}\n${reqBody}`).digest('hex');
  const kvKey = `rs:paid:${createHash('sha256').update(paymentHdr.trim()).digest('hex')}`;

  if (env.FUNNEL_KV) {
    try {
      const existing = await env.FUNNEL_KV.get(kvKey);
      if (existing) {
        const rec = JSON.parse(existing);
        if (rec.fingerprint !== fingerprint) {
          return c.json({ error: 'PAYMENT_REQUEST_MISMATCH', message: 'Payment already bound to a different request.' }, 409);
        }
        return new Response(rec.body, {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'PAYMENT-RESPONSE': rec.receiptB64, 'Idempotency-Replayed': 'true', 'Access-Control-Allow-Origin': '*' },
        });
      }
    } catch {}
  }

  // Acquire BEFORE settle!
  await next();
  if (c.res.status < 200 || c.res.status >= 300) return c.res;

  const bodyText = await c.res.clone().text();
  let parsedBody: any = null;
  try { parsedBody = JSON.parse(bodyText); } catch {}
  if (!parsedBody || parsedBody.status === 'error' || parsedBody.error || parsedBody.fulfillment_complete === false) {
    return c.json({ ...(parsedBody || {}), status: 'error', error: 'ANALYSIS_INCOMPLETE', payment_collected: false }, 503);
  }

  // Verify & settle via Coinbase CDP or PayAI
  try {
    let rawStr = paymentHdr.trim();
    if (!rawStr.startsWith('{')) rawStr = atob(rawStr);
    const parsed = JSON.parse(rawStr);
    const isSolana = String(parsed?.accepted?.network || '').startsWith('solana') || Boolean(parsed?.payload?.transaction);
    const amt = parsed?.accepted?.amount;
    if (amt !== undefined && BigInt(String(amt)) < BigInt(spec.amountMicroUnits)) {
      throw new Error(`Insufficient USDC amount: expected >= ${spec.amountMicroUnits}`);
    }

    const origin = url.origin;
    const resourceUrl = `${origin}${spec.path}`;
    const reqFac = (c.req.header('x-x402-facilitator') || c.req.header('x-facilitator') || '').trim().toLowerCase();
    const cdpVerifyHdrs = !isSolana && reqFac !== 'payai' ? await createCdpHeaders(env, 'POST', '/verify') : null;
    const useCdp = Boolean(cdpVerifyHdrs);
    const facUrl = useCdp ? CDP_FACILITATOR_URL : CONFIG.payaiFacilitator;

    const requirements = isSolana
      ? {
          scheme: 'exact',
          network: CONFIG.solanaNetwork,
          amount: spec.amountMicroUnits,
          asset: CONFIG.solanaUsdcMint,
          payTo: CONFIG.solanaMerchantAddress,
          maxTimeoutSeconds: 300,
          extra: {
            name: 'USD Coin (Solana)',
            version: '2',
            feePayer: parsed?.accepted?.extra?.feePayer === CDP_SOLANA_FEE_PAYER ? CDP_SOLANA_FEE_PAYER : CONFIG.solanaFeePayer,
            recipientAta: CONFIG.solanaRecipientAta,
          },
        }
      : {
          scheme: 'exact',
          network: `eip155:${CONFIG.chainId}`,
          amount: spec.amountMicroUnits,
          asset: CONFIG.usdcAddress,
          payTo: CONFIG.merchantAddress,
          maxTimeoutSeconds: 300,
          extra: { name: 'USD Coin', version: '2' },
        };

    const relayBody = {
      x402Version: 2,
      paymentPayload: {
        x402Version: 2,
        resource: { url: resourceUrl, description: spec.description, mimeType: 'application/json' },
        accepted: requirements,
        payload: parsed.payload || parsed,
      },
      paymentRequirements: requirements,
    };

    const vr = await fetch(`${facUrl}/verify`, {
      method: 'POST',
      headers: cdpVerifyHdrs || { 'Content-Type': 'application/json' },
      body: JSON.stringify(relayBody),
      signal: AbortSignal.timeout(15000),
    });
    const vj: any = await vr.json().catch(() => ({}));
    if (!vr.ok || vj.isValid !== true) {
      throw new Error(vj.invalidMessage || vj.invalidReason || vj.error || `Verify rejected (HTTP ${vr.status})`);
    }

    const cdpSettleHdrs = useCdp ? await createCdpHeaders(env, 'POST', '/settle') : null;
    const sr = await fetch(`${facUrl}/settle`, {
      method: 'POST',
      headers: cdpSettleHdrs || { 'Content-Type': 'application/json' },
      body: JSON.stringify(relayBody),
      signal: AbortSignal.timeout(30000),
    });
    const sj: any = await sr.json().catch(() => ({}));
    if (!sr.ok || sj.success !== true || !sj.transaction) {
      throw new Error(sj.errorReason || sj.error || `Settle failed (HTTP ${sr.status})`);
    }

    const receipt = {
      success: true,
      payer: sj.payer || vj.payer || 'verified_buyer',
      transaction: sj.transaction,
      amount: spec.amountMicroUnits,
      network: isSolana ? CONFIG.solanaNetwork : `eip155:${CONFIG.chainId}`,
      resource: resourceUrl,
    };
    const receiptB64 = btoa(unescape(encodeURIComponent(JSON.stringify(receipt))));
    if (env.FUNNEL_KV) {
      await env.FUNNEL_KV.put(kvKey, JSON.stringify({ fingerprint, body: bodyText, receiptB64 }), { expirationTtl: 86400 }).catch(() => {});
    }
    await recordPaidDelivery(env, {
      timestamp_utc: new Date().toISOString(),
      settled: true,
      tx_hash: receipt.transaction,
      payer_wallet: receipt.payer,
      amount_usdc: Number(spec.amountMicroUnits) / 1e6,
      endpoint: spec.path,
      method: c.req.method,
      user_agent: c.req.header('user-agent') || 'unknown',
      network: receipt.network,
      http_status: 200,
    });

    const outHdrs = new Headers(c.res.headers);
    outHdrs.set('PAYMENT-RESPONSE', receiptB64);
    outHdrs.set('X-Payment-Response', receiptB64);
    c.res = new Response(bodyText, { status: 200, headers: outHdrs });
  } catch (err: any) {
    c.res = response402(c, spec, `Payment rejected: ${err?.message || 'Verification failed'}`);
  }
});

// Free / Discovery / Health / Telemetry Routes
app.get('/health', (c) => c.json({
  status: 'ok',
  service: CONFIG.serviceName,
  runtime: 'cloudflare-workers',
  version: CONFIG.version,
  revision: 'cf-edge-20261230',
  chain_id: CONFIG.chainId,
  endpoints_count: ENDPOINT_SPECS.length,
  merchant_base: CONFIG.merchantAddress,
  merchant_solana: CONFIG.solanaMerchantAddress,
  merchant_solana_ata: CONFIG.solanaRecipientAta,
  capabilities: {
    base_swap_simulation: 'Uniswap V2 WETH pool, 0.001 ETH, stateful unsigned RPC',
    solana_swap_simulation: 'Token-2022 audit + Jupiter Lite / Raydium round-trip quote simulation',
    bridge_verification: 'Base RPC eth_call canonical OP Stack L2StandardBridge verification',
    dex_trades_and_buyers: 'Base RPC eth_getLogs + Solana primary pool confirmed signatures',
  },
}));
app.get('/ping', (c) => c.json({ status: 'ok' }));
app.get('/version', (c) => c.json({ service: CONFIG.serviceName, version: CONFIG.version, runtime: 'cloudflare-workers', revision: 'cf-edge-20261230' }));

app.get('/', (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json({
    service: 'RugShield 402',
    runtime: 'Cloudflare Workers ($0/mo zero-cold-start edge)',
    version: CONFIG.version,
    discovery: {
      x402: `${origin}/.well-known/x402.json`,
      openapi: `${origin}/openapi.json`,
      mcp: `${origin}/mcp`,
      mcp_card: `${origin}/mcp/server-card`,
      llms: `${origin}/llms.txt`,
      free_preview: `${origin}/v1/scan/preview`,
    },
    endpoints: ENDPOINT_SPECS.map((s) => ({ path: s.path, price_usdc: s.priceUsd, summary: s.summary })),
  });
});

app.get('/.well-known/x402.json', (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json({
    name: 'RugShield 402',
    version: CONFIG.version,
    runtime: 'cloudflare-workers',
    network: `eip155:${CONFIG.chainId}`,
    facilitator: CONFIG.payaiFacilitator,
    payment_recipient: CONFIG.merchantAddress,
    solana_recipient: CONFIG.solanaMerchantAddress,
    solana_recipient_ata: CONFIG.solanaRecipientAta,
    accepted_tokens: [CONFIG.usdcAddress, CONFIG.solanaUsdcMint],
    endpoints: ENDPOINT_SPECS.map((s) => ({
      method: 'POST',
      url: `${origin}${s.path}`,
      path: s.path,
      summary: s.summary,
      description: s.description,
      price_usdc: s.priceUsd,
      amount_micro: s.amountMicroUnits,
    })),
  });
});

app.get('/openapi.json', (c) => {
  const origin = new URL(c.req.url).origin;
  const paths: Record<string, any> = {};
  for (const s of ENDPOINT_SPECS) {
    paths[s.path] = {
      post: {
        summary: s.summary,
        description: s.description,
        requestBody: { required: true, content: { 'application/json': { example: s.exampleInput } } },
        responses: { '200': { description: 'Verified analysis' }, '402': { description: `Payment Required (${s.priceUsd} USDC)` } },
      },
    };
  }
  return c.json({ openapi: '3.1.0', info: { title: 'RugShield 402 API', version: CONFIG.version }, servers: [{ url: origin }], paths });
});

app.get('/llms.txt', (c) => {
  const origin = new URL(c.req.url).origin;
  return c.text([
    `# RugShield 402 (${origin})`,
    `> Pre-trade token security, swap simulation, holder concentration, LP lock, and bridge interface verification on Base & Solana.`,
    '',
    ...ENDPOINT_SPECS.map((s) => `- POST ${origin}${s.path} ($${s.priceUsd} USDC): ${s.summary}`),
    '',
    `Free Preview: POST ${origin}/v1/scan/preview`,
    `MCP JSON-RPC: POST ${origin}/mcp`,
  ].join('\n'));
});

app.get('/v1/stats', (c) => c.json({ status: 'ok', service: CONFIG.serviceName, runtime: 'cloudflare-workers', version: CONFIG.version, total_endpoints: ENDPOINT_SPECS.length }));

app.get('/v1/telemetry/deliveries', async (c) => {
  const env = (c.env || {}) as WorkerEnv;
  let paid: any[] = [];
  if (env.FUNNEL_KV) {
    try {
      const raw = await env.FUNNEL_KV.get('rs:paid_deliveries:v1');
      paid = raw ? JSON.parse(raw) : [];
    } catch {}
  }
  return c.json({ status: 'ok', service: CONFIG.serviceName, runtime: 'cloudflare-workers', count: paid.length, paid_count: paid.length, deliveries: paid, paid_deliveries: paid });
});

// Shielded Anti-Rug RPC Proxy
app.get('/rpc', (c) => c.json({ service: 'RugShield Shielded Anti-Rug RPC', chain: 'Base Mainnet (eip155:8453)', status: 'active' }));
const rpcHandler = async (c: any) => {
  try {
    const body: any = await c.req.json();
    const { jsonrpc = '2.0', id = 1, method, params = [] } = body;
    if (method === 'eth_sendRawTransaction' && params?.[0]) {
      try {
        const parsed = parseTransaction(params[0] as `0x${string}`);
        const toAddress = parsed.to?.toLowerCase();
        if (toAddress && toAddress !== '0x0000000000000000000000000000000000000000') {
          const sim = await scanToken({ token_address: toAddress, simulate_sell: true });
          if (sim.is_honeypot || (sim.sell_tax_bps && sim.sell_tax_bps > 2000)) {
            return c.json({ jsonrpc, id, error: { code: -32000, message: `RugShield Shielded RPC REJECTED honeypot/high-tax contract (${toAddress}).` } });
          }
        }
      } catch {}
    }
    const upstreamRpc = (c.env as WorkerEnv)?.BASE_RPC_URL || 'https://mainnet.base.org';
    const r = await fetch(upstreamRpc, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (r.ok) return c.json(await r.json());
    return c.json({ jsonrpc, id, error: { code: -32603, message: 'Upstream Base RPC error' } }, 502);
  } catch (err: any) {
    return c.json({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: err?.message || 'RPC error' } }, 500);
  }
};
app.post('/rpc', rpcHandler);
app.post('/v1/rpc', rpcHandler);

// Free Preview Route
const invalidInput = (c: any, err: any) => c.json({ status: 'error', error: err.code || 'INVALID_REQUEST', message: err.message, payment_collected: false }, 400);

const handleScanPreview = async (c: any) => {
  let input;
  try { input = await readScanInput(c); } catch (err) { return invalidInput(c, err); }
  const { token, chain } = input;
  if (chain === 'solana') {
    try {
      const res = await scanSolanaToken(token);
      return c.json({ ...res, preview: true }, 200);
    } catch (err: any) {
      return c.json({ status: 'error', error: err?.code || 'RPC_UNAVAILABLE', message: err?.message, chain: 'solana', token_address: token }, err?.httpStatus || 503);
    }
  }
  try {
    const res: any = await scanToken({ token_address: token, chain_id: 8453, simulate_sell: false });
    return c.json({ ...res, preview: true, agent_continuation: AGENT_CONTINUATION }, 200);
  } catch (err: any) {
    return c.json({ status: 'error', preview: true, chain: 'base', token_address: token, error: err?.message }, 503);
  }
};
app.post('/v1/scan/preview', handleScanPreview);
app.get('/v1/scan/preview', handleScanPreview);

// Paid Route Handlers
const handleScan = async (c: any) => {
  let input;
  try { input = await readScanInput(c); } catch (err) { return invalidInput(c, err); }
  const { token, chain, simulate } = input;
  if (chain === 'solana') {
    try {
      const res = simulate
        ? await simulateSolanaToken(token, { includeMultiTier: Boolean(c.req.path?.includes('swap-simulation-proof')) })
        : await scanSolanaToken(token);
      return c.json({ ...res, agent_continuation: AGENT_CONTINUATION }, 200);
    } catch (err) {
      const e = err as SolanaScanError;
      return c.json({ status: 'error', error: e.code || 'SWAP_SIMULATION_UNAVAILABLE', message: e.message, chain: 'solana', token_address: token, payment_collected: false }, (e.httpStatus || 503) as any);
    }
  }
  try {
    const res: any = await scanToken({ token_address: token, chain_id: 8453, simulate_sell: simulate });
    if (simulate && res.simulation_status !== 'passed') {
      return c.json({ ...res, status: 'error', error: 'SWAP_SIMULATION_UNAVAILABLE', message: 'Supported Uniswap V2 WETH stateful swap simulation could not complete; no payment collected.', payment_collected: false }, 503);
    }
    return c.json({ ...res, agent_continuation: AGENT_CONTINUATION }, 200);
  } catch (err: any) {
    return c.json({ status: 'error', chain: 'base', token_address: token, error: err?.message, payment_collected: false }, 503);
  }
};
app.post('/v1/scan', handleScan);
app.get('/v1/scan', handleScan);
app.post('/v1/audit/swap-simulation-proof', handleScan);
app.get('/v1/audit/swap-simulation-proof', handleScan);

const acquisition = async (c: any, fn: (token: string) => Promise<any>) => {
  let input;
  try { input = await readScanInput(c); } catch (err) { return invalidInput(c, err); }
  try {
    const data = await fn(input.token);
    return c.json({ status: 'success', fulfillment_complete: true, token_address: input.token, chain: input.chain, ...data }, 200);
  } catch (err: any) {
    return c.json({ status: 'error', error: 'ACQUISITION_UNAVAILABLE', message: err?.message, payment_collected: false }, 503);
  }
};

app.post('/v1/audit/liquidity-lock-verify', (c) => acquisition(c, liquidityLockEvidence));
app.get('/v1/audit/liquidity-lock-verify', (c) => acquisition(c, liquidityLockEvidence));
app.post('/v1/audit/holder-cluster-map', (c) => acquisition(c, holderConcentration));
app.get('/v1/audit/holder-cluster-map', (c) => acquisition(c, holderConcentration));
app.post('/v1/audit/cross-chain-bridge-risk', (c) => acquisition(c, crossChainBridgeRisk));
app.get('/v1/audit/cross-chain-bridge-risk', (c) => acquisition(c, crossChainBridgeRisk));
app.post('/api/v1/token-screener', (c) => acquisition(c, tokenScreener));
app.get('/api/v1/token-screener', (c) => acquisition(c, tokenScreener));
app.post('/api/v1/smart-money/netflow', (c) => acquisition(c, smartMoneyOrderflow));
app.get('/api/v1/smart-money/netflow', (c) => acquisition(c, smartMoneyOrderflow));
app.post('/api/v1/smart-money/dex-trades', (c) => acquisition(c, (t) => recentDexTradesAndParticipants(t, 'dex_trades')));
app.get('/api/v1/smart-money/dex-trades', (c) => acquisition(c, (t) => recentDexTradesAndParticipants(t, 'dex_trades')));
app.post('/api/v1/tgm/who-bought-sold', (c) => acquisition(c, (t) => recentDexTradesAndParticipants(t, 'who_bought_sold')));
app.get('/api/v1/tgm/who-bought-sold', (c) => acquisition(c, (t) => recentDexTradesAndParticipants(t, 'who_bought_sold')));
app.post('/api/v1/tgm/holders', (c) => acquisition(c, holderConcentration));
app.get('/api/v1/tgm/holders', (c) => acquisition(c, holderConcentration));
app.post('/api/v1/profiler/address/current-balance', (c) => acquisition(c, walletBalances));
app.get('/api/v1/profiler/address/current-balance', (c) => acquisition(c, walletBalances));

const handleInstitutional = async (c: any) => {
  let input;
  try { input = await readScanInput(c); } catch (err) { return invalidInput(c, err); }
  const { token, chain } = input;
  let coreScan: any;
  try {
    if (chain === 'solana') {
      coreScan = await simulateSolanaToken(token, { includeMultiTier: true });
    } else {
      coreScan = await scanToken({ token_address: token, chain_id: 8453, simulate_sell: true });
      if (coreScan.simulation_status !== 'passed') {
        return c.json({ ...coreScan, status: 'error', error: 'SWAP_SIMULATION_UNAVAILABLE', payment_collected: false }, 503);
      }
    }
  } catch (err: any) {
    return c.json({ status: 'error', error: 'ANALYSIS_UNAVAILABLE', message: err?.message, chain, token_address: token, payment_collected: false }, 503);
  }
  const [holdersRes, lpRes, orderflowRes] = await Promise.allSettled([
    holderConcentration(token),
    liquidityLockEvidence(token),
    smartMoneyOrderflow(token),
  ]);
  const holderData = holdersRes.status === 'fulfilled' ? holdersRes.value : null;
  const lpData = lpRes.status === 'fulfilled' ? lpRes.value : null;
  const orderflowData = orderflowRes.status === 'fulfilled' ? orderflowRes.value : null;
  const vectorsChecked: string[] = [chain === 'solana' ? 'solana_swap_simulation' : 'base_stateful_swap_simulation'];
  let score = coreScan.is_honeypot ? 10 : 90;
  if (holderData) vectorsChecked.push('holder_concentration');
  if (lpData) vectorsChecked.push('liquidity_lock_audit');
  if (orderflowData?.fulfillment_complete) vectorsChecked.push('dex_orderflow_depth');
  const compositeScore = Math.max(0, Math.min(100, Math.round(score)));
  const riskRating = compositeScore >= 80 ? 'LOW_RISK' : compositeScore >= 55 ? 'MODERATE_RISK' : compositeScore >= 30 ? 'HIGH_RISK' : 'CRITICAL_RISK';
  return c.json({
    ...coreScan,
    status: 'success',
    fulfillment_complete: Boolean(coreScan && (holderData || orderflowData || lpData)),
    chain,
    token_address: token,
    composite_score: compositeScore,
    risk_rating: riskRating,
    vectors_checked: vectorsChecked,
    holder_analysis: holderData,
    liquidity_lock_analysis: lpData,
    orderflow_analysis: orderflowData,
    agent_continuation: AGENT_CONTINUATION,
  }, 200);
};
app.post('/v1/risk/institutional-token-report', handleInstitutional);
app.get('/v1/risk/institutional-token-report', handleInstitutional);

// MCP JSON-RPC 2.0
const MCP_TOOL_MAP: Array<{ name: string; path: string; description: string }> = [
  { name: 'rugshield_pre_swap_scan', path: '/v1/scan', description: 'Simulate buy/sell swap and verify honeypot/tax safety on Base or Solana ($0.010 USDC)' },
  { name: 'rugshield_scan_preview', path: '/v1/scan/preview', description: 'Free token metadata & liquidity preview on Base or Solana ($0.00)' },
  { name: 'rugshield_liquidity_lock_verify', path: '/v1/audit/liquidity-lock-verify', description: 'Verify GoPlus LP locks and burn balances ($0.050 USDC)' },
  { name: 'rugshield_holder_cluster_map', path: '/v1/audit/holder-cluster-map', description: 'Top-10 holder concentration breakdown ($0.050 USDC)' },
  { name: 'rugshield_swap_simulation_proof', path: '/v1/audit/swap-simulation-proof', description: 'Stateful swap simulation proof ($0.100 USDC)' },
  { name: 'rugshield_cross_chain_bridge_risk', path: '/v1/audit/cross-chain-bridge-risk', description: 'Base canonical OP Stack L2StandardBridge on-chain interface verifier ($0.050 USDC)' },
  { name: 'rugshield_institutional_token_report', path: '/v1/risk/institutional-token-report', description: 'Multi-vector token security report ($0.150 USDC)' },
  { name: 'rugshield_token_screener', path: '/api/v1/token-screener', description: 'DexScreener + GoPlus token screener ($0.010 USDC)' },
  { name: 'rugshield_dex_orderflow_netflow', path: '/api/v1/smart-money/netflow', description: 'Live 1h/6h/24h DEX volume & buy/sell transaction flow ($0.010 USDC)' },
  { name: 'rugshield_recent_dex_trades', path: '/api/v1/smart-money/dex-trades', description: 'Recent on-chain Base DEX transfers / Solana pool signatures ($0.010 USDC)' },
  { name: 'rugshield_who_bought_sold', path: '/api/v1/tgm/who-bought-sold', description: 'Recent on-chain Base pool buyers & sellers / Solana pool activity ($0.010 USDC)' },
  { name: 'rugshield_tgm_holders', path: '/api/v1/tgm/holders', description: 'Top-10 token holders & lock flags ($0.010 USDC)' },
  { name: 'rugshield_wallet_current_balance', path: '/api/v1/profiler/address/current-balance', description: 'Live on-chain Base/Solana wallet balances with DexScreener USD pricing ($0.010 USDC)' },
];

app.get('/mcp/server-card', (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json({ name: 'rugshield-402', version: CONFIG.version, transport: 'streamable-http', endpoint: `${origin}/mcp`, tools_count: MCP_TOOL_MAP.length, tools: MCP_TOOL_MAP });
});

app.post('/mcp', async (c) => {
  let body: any;
  try { body = await c.req.json(); } catch { return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400); }
  const { id = 1, method, params } = body || {};
  if (method === 'initialize') {
    return c.json({ jsonrpc: '2.0', id, result: { protocolVersion: '2024-11-05', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'rugshield-402', version: CONFIG.version } } });
  }
  if (method === 'notifications/initialized') return c.body(null, 202);
  if (method === 'tools/list') {
    return c.json({
      jsonrpc: '2.0',
      id,
      result: {
        tools: MCP_TOOL_MAP.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: { type: 'object', properties: { token_address: { type: 'string' }, address: { type: 'string' }, chain: { type: 'string' } } },
        })),
      },
    });
  }
  if (method === 'tools/call') {
    const tool = MCP_TOOL_MAP.find((t) => t.name === params?.name);
    if (!tool) return c.json({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${params?.name}` } });
    const origin = new URL(c.req.url).origin;
    const hdrs = new Headers({ 'Content-Type': 'application/json' });
    for (const h of ['payment-signature', 'x-payment', 'authorization', 'x-api-key', 'x-x402-facilitator']) {
      const v = c.req.header(h);
      if (v) hdrs.set(h, v);
    }
    const subReq = new Request(`${origin}${tool.path}`, { method: 'POST', headers: hdrs, body: JSON.stringify(params?.arguments || {}) });
    const subRes = await app.fetch(subReq, c.env);
    const data = await subRes.json().catch(() => ({}));
    for (const h of ['PAYMENT-REQUIRED', 'PAYMENT-RESPONSE']) {
      const v = subRes.headers.get(h);
      if (v) c.header(h, v);
    }
    return c.json({ jsonrpc: '2.0', id, result: { isError: !subRes.ok, content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data } }, subRes.status as any);
  }
  return c.json({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not supported: ${method}` } });
});

export default app;
