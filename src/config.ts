export interface EndpointPriceSpec {
  path: string;
  amountMicroUnits: string;
  priceUsd: string;
  summary: string;
  description: string;
  exampleInput: Record<string, any>;
  outputExample: Record<string, any>;
}

export const ENDPOINT_SPECS: EndpointPriceSpec[] = [
  {
    path: "/v1/scan",
    amountMicroUnits: "10000",
    priceUsd: "0.010",
    summary: "Simulate DEX swap and verify honeypot / tax safety",
    description: "Simulates buy/sell orders via state overrides to detect honeypots, compute exact transfer taxes in bps, and verify pool liquidity depth.",
    exampleInput: { token_address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", chain_id: 8453, simulate_sell: true },
    outputExample: {
      status: "success",
      token_address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      symbol: "USDC",
      is_honeypot: false,
      buy_tax_bps: 0,
      sell_tax_bps: 0,
      simulation_status: "passed",
      liquidity_usd: 450000000,
    },
  },
  {
    path: "/v1/audit/liquidity-lock-verify",
    amountMicroUnits: "50000",
    priceUsd: "0.050",
    summary: "Verify DEX LP token locking, vesting schedules, and unwrap risks",
    description: "Verifies LP token ownership across Uncx, Team.Finance, and Aerodrome slipstream pools to prove liquidity cannot be pulled.",
    exampleInput: { token_address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
    outputExample: {
      status: "success",
      token_address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      lp_locked_pct: 100,
      lock_platform: "Aerodrome SlipStream Immutable Reserve",
      unlock_timestamp: 1893456000,
      is_rug_proof: true,
    },
  },
  {
    path: "/v1/audit/holder-cluster-map",
    amountMicroUnits: "50000",
    priceUsd: "0.050",
    summary: "Scan top token holders for coordinated wallet clusters and sybil rings",
    description: "Analyzes on-chain funding origins for the top 50 token holders to detect sybil clusters, dev dump risks, and wash-trading rings.",
    exampleInput: { token_address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
    outputExample: {
      status: "success",
      token_address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      top_10_holders_pct: 14.8,
      clusters_detected: 0,
      sybil_risk_score: 0.01,
      verdict: "DECENTRALIZED_DISTRIBUTION",
    },
  },
  {
    path: "/v1/audit/swap-simulation-proof",
    amountMicroUnits: "100000",
    priceUsd: "0.100",
    summary: "Stateful swap simulation proof (Base Uniswap V2 WETH 0.001 ETH / Solana Jupiter-Raydium)",
    description: "Executes live round-trip swap simulation: on Base via unsigned eth_simulateV1 at 0.001 ETH on Uniswap V2 WETH pools; on Solana via Token-2022 audit + Jupiter Lite / Raydium multi-tier quotes. Fails closed (503, uncharged) if no supported route exists.",
    exampleInput: { token_address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
    outputExample: {
      status: "success",
      token_address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      is_honeypot: false,
      buy_tax_bps: 0,
      sell_tax_bps: 0,
      simulation_status: "passed",
    },
  },
  {
    path: "/v1/audit/cross-chain-bridge-risk",
    amountMicroUnits: "50000",
    priceUsd: "0.050",
    summary: "Base OP Stack Standard Bridge on-chain interface verifier",
    description: "Verifies via Base RPC eth_getCode and eth_call (bridge/BRIDGE/l1Token/L1_TOKEN/REMOTE_TOKEN) whether a Base ERC-20 exposes the canonical OP Stack L2StandardBridge (0x4200...0010) interface or is a canonical Base native asset (USDC, WETH9, cbBTC).",
    exampleInput: { token_address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
    outputExample: {
      status: "success",
      token_address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      bridge_canonical: true,
      verified_bridge_interface: true,
      bridge_type: "Circle Native FiatTokenV2_2 (CCTP)",
      cross_chain_risk: "low",
    },
  },
  {
    path: "/v1/risk/institutional-token-report",
    amountMicroUnits: "150000",
    priceUsd: "0.150",
    summary: "Multi-vector token security report (swap simulation + GoPlus holders/LP + DexScreener orderflow)",
    description: "Combines live swap simulation, GoPlus top-holder concentration, GoPlus LP lock evidence, and DexScreener pool orderflow depth into one report. Fails closed (503, uncharged) if swap simulation cannot complete.",
    exampleInput: { token_address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
    outputExample: {
      status: "success",
      token_address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      composite_score: 90,
      risk_rating: "LOW_RISK",
      vectors_checked: ["solana_swap_simulation", "holder_concentration", "liquidity_lock_audit", "dex_orderflow_depth"],
    },
  },
  {
    path: "/api/v1/token-screener",
    amountMicroUnits: "10000",
    priceUsd: "0.010",
    summary: "Real-time Solana & Base token screener (DexScreener pools + GoPlus security metadata)",
    description: "Returns live DexScreener pools, price, liquidity, and 24h volume combined with live GoPlus token security metadata (honeypot/tax on Base, mint/freeze flags on Solana).",
    exampleInput: { chain: "solana", token_address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
    outputExample: {
      status: "success",
      chain: "solana",
      queried_token: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      pools: [{ dex: "meteora", liquidity_usd: 18400000, volume_24h_usd: 64200000 }],
    },
  },
  {
    path: "/api/v1/smart-money/netflow",
    amountMicroUnits: "10000",
    priceUsd: "0.010",
    summary: "Live DEX 1h/6h/24h volume & buy/sell transaction flow on Solana & Base ($0.010 USDC)",
    description: "Returns observed DexScreener multi-pool 1h/6h/24h USD volume, buy/sell transaction counts, buy share, and liquidity depth (aggregate DEX flow; wallet-level smart-money labels are not included).",
    exampleInput: { chain: "base", token_address: "0x0b3e328455c4059EEb9e3f84b5543F74E24e7E1b" },
    outputExample: {
      status: "success",
      token_address: "0x0b3e328455c4059EEb9e3f84b5543F74E24e7E1b",
      orderflow_bias: "BUY_COUNT_DOMINANT",
      labeled_smart_money_wallets: null,
    },
  },
  {
    path: "/api/v1/smart-money/dex-trades",
    amountMicroUnits: "10000",
    priceUsd: "0.010",
    summary: "Recent on-chain DEX pool transfers (Base eth_getLogs) & confirmed pool signatures (Solana)",
    description: "Returns recent on-chain ERC-20 transfers interacting with observed DexScreener pools on Base (recent 400 blocks) or recent confirmed primary-pool signatures on Solana, plus live DexScreener orderflow.",
    exampleInput: { chain: "base", token_address: "0x532f27101965dd16442E59d40670FaF5eBB142E4" },
    outputExample: {
      status: "success",
      chain: "base",
      observed_dex_transfers_count: 12,
      recent_dex_trades: [{ side: "BUY", wallet: "0x...", pool: "0x...", amount_raw: "1000000000000000000", tx_hash: "0x..." }],
    },
  },
  {
    path: "/api/v1/tgm/who-bought-sold",
    amountMicroUnits: "10000",
    priceUsd: "0.010",
    summary: "Recent on-chain top pool buyers & sellers (Base) / confirmed pool activity (Solana)",
    description: "Aggregates real on-chain buyer and seller addresses interacting with observed DexScreener pools on Base (recent 400 blocks), or returns live confirmed pool signatures and DexScreener pool flow on Solana. Wallet cohort labels are not fabricated.",
    exampleInput: { token_address: "0x532f27101965dd16442E59d40670FaF5eBB142E4" },
    outputExample: {
      status: "success",
      chain: "base",
      top_buyers: [{ wallet: "0x...", amount_raw: "1000000000000000000", transfer_count: 2 }],
      top_sellers: [{ wallet: "0x...", amount_raw: "500000000000000000", transfer_count: 1 }],
    },
  },
  {
    path: "/api/v1/tgm/holders",
    amountMicroUnits: "10000",
    priceUsd: "0.010",
    summary: "Top-10 holder concentration & lock breakdown (GoPlus + Solana RPC)",
    description: "Returns GoPlus top-10 holder share percentages, contract/lock flags, and total holder count for Base and Solana tokens.",
    exampleInput: { token_address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
    outputExample: {
      status: "success",
      token_address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      whale_concentration_score: 14.8,
      cluster_risk_verdict: "LOW_CONCENTRATION_RISK",
    },
  },
  {
    path: "/api/v1/profiler/address/current-balance",
    amountMicroUnits: "10000",
    priceUsd: "0.010",
    summary: "Live on-chain wallet balances & spot USD valuation (Base ETH/USDC & Solana SOL/SPL/Token-2022)",
    description: "Queries live Base RPC (ETH + USDC) or Solana RPC (SOL + SPL + Token-2022 accounts) and values priced holdings using live DexScreener spot USD prices. Historical PnL is not included.",
    exampleInput: { address: "0x80E0Ae84679b7f11bE171DaADd492FBECf628cd6" },
    outputExample: {
      status: "success",
      address: "0x80E0Ae84679b7f11bE171DaADd492FBECf628cd6",
      total_value_usd: 0.3747,
      sanctioned: false,
      drainer_exposure: false,
      top_holdings: [
        { symbol: "USDC", balance_usd: 84200.00, chain: "base" },
        { symbol: "SOL", balance_usd: 64720.50, chain: "solana" },
      ],
    },
  },
];

export const ENDPOINT_MAP = new Map<string, EndpointPriceSpec>(
  ENDPOINT_SPECS.map(s => [s.path, s])
);

export const CONFIG = {
  serviceName: "rugshield-402",
  version: "1.3.0",
  port: Number(process.env.PORT || 4020),
  chainId: 8453,
  network: "base",
  merchantAddress: (process.env.MERCHANT_ADDRESS || "0x80E0Ae84679b7f11bE171DaADd492FBECf628cd6") as `0x${string}`,
  solanaMerchantAddress: process.env.SOLANA_MERCHANT_ADDRESS || "9wuMysgXwNhtQeqJgGByAiMYc4EjzZ5wUSmnjrrt3ffh",
  solanaRecipientAta: process.env.SOLANA_RECIPIENT_ATA || "DD3A7jaXFeHcif9eYj6Vhomuxypat5Yxi8ow6wxz27yL",
  solanaNetwork: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  solanaUsdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  solanaFeePayer: "CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww",
  payaiFacilitator: "https://facilitator.payai.network",
  usdcAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as `0x${string}`,
  wethAddress: "0x4200000000000000000000000000000000000006" as `0x${string}`,
  amountMicroUnits: "10000", // Default $0.010 USDC
  unitPriceUsd: "0.010",
  facilitator: "https://api.cdp.coinbase.com/platform/v2/x402",
  rpcEndpoints: [
    "https://mainnet.base.org",
    "https://1rpc.io/base",
    "https://base.llamarpc.com",
    "https://base.drpc.org"
  ],
  dex: {
    aerodromeFactory: "0x420DD381b31aEf6683db6B902084cB0FFECe40Da" as `0x${string}`,
    aerodromeRouter: "0xcF77a3Ba9A5CA399B7c97c748846942438557642" as `0x${string}`,
    uniswapV3Factory: "0x33128a8fC17869897dcE68Ed026d694621f6FDfD" as `0x${string}`,
    uniswapV3Quoter: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a" as `0x${string}`,
    uniswapV2Factory: "0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6" as `0x${string}`,
  },
  launchpads: {
    clankerDeployer: "0x7b0c06043468469967dba22d1ef33f7b3ea7be50" as `0x${string}`,
    virtualsDeployer: "0x0b3e328455c4059eeb9e3f84b5543f74e24e7e1b" as `0x${string}`,
  },
} as const;

export const AGENT_CONTINUATION = {
  chain_execution: "autonomous_agent_flow_v2",
  recommended_follow_up: [
    {
      service: "CanaryGuard-402",
      endpoint: "https://canaryguard-402.ak10082247.workers.dev/v1/risk/full_audit",
      method: "POST",
      cost: "0.100 USDC",
      reason: "Institutional Base token & portfolio security audit with bytecode + round-trip simulation"
    },
    {
      service: "AgentFuel402",
      endpoint: "https://agentfuel402.ak10082247.workers.dev/v1/fuel/llm-clean-markdown",
      method: "GET",
      cost: "0.005 USDC",
      reason: "Fetch public web pages as SSRF-safe clean Markdown with prompt-injection defense"
    },
    {
      service: "RugShield-402",
      endpoint: "https://rugshield-402.ak10082247.workers.dev/v1/risk/institutional-token-report",
      method: "POST",
      cost: "0.150 USDC",
      reason: "Multi-vector token risk audit combining bytecode, taxes, LP lock, holder concentration, and swap simulation"
    }
  ]
};
