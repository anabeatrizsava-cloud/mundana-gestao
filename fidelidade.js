// =========================================================
// Mundana | Edge Function "fidelidade"
// Cartão fidelidade: cria cartão, dá carimbo, resgata e
// sincroniza com o Google Wallet.
//
// Secrets necessários (Edge Functions > Secrets):
//   GOOGLE_WALLET_ISSUER_ID  -> 3388000000023252821
//   GOOGLE_SA_JSON           -> conteúdo inteiro do arquivo JSON da conta de serviço
//   MUNDANA_IMG_BASE         -> link público da pasta das imagens no Storage
//                               (ex.: https://xxx.supabase.co/storage/v1/object/public/publico/wallet)
//   MUNDANA_IMG_VERSAO       -> número da versão das imagens (ex.: 1). Troque
//                               quando subir imagens novas, pra furar o cache do Google
//   MUNDANA_CARTAO_URL       -> link da página do cartão web
//   FIDELIDADE_WEBHOOK_SECRET -> senha que o Make envia no carimbo automático
//
// Imagens esperadas na pasta: logo-redondo.png, logo-horizontal.png,
// carimbos-0.png ... carimbos-5.png
// =========================================================

import { createClient } from "npm:@supabase/supabase-js@2";
import { SignJWT, importPKCS8 } from "npm:jose@5";

const ISSUER = Deno.env.get("GOOGLE_WALLET_ISSUER_ID") ?? "";
const SA = JSON.parse(Deno.env.get("GOOGLE_SA_JSON") ?? "{}");
const IMG_BASE = (Deno.env.get("MUNDANA_IMG_BASE") ?? "").replace(/\/+$/, "");
const IMG_VERSAO = Deno.env.get("MUNDANA_IMG_VERSAO") ?? "1";
const CARTAO_URL = Deno.env.get("MUNDANA_CARTAO_URL") ?? "";
const WEBHOOK_SECRET = Deno.env.get("FIDELIDADE_WEBHOOK_SECRET") ?? "";
const COR_FUNDO = "#B2AEC3"; // lavanda

const img = (arquivo: string) => `${IMG_BASE}/${arquivo}?v=${IMG_VERSAO}`;
const imagem = (arquivo: string, descricao: string) => ({
  sourceUri: { uri: img(arquivo) },
  contentDescription: { defaultValue: { language: "pt-BR", value: descricao } },
});

const CLASS_ID = `${ISSUER}.ritual_de_recompensas`;
const WALLET = "https://walletobjects.googleapis.com/walletobjects/v1";

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

// ---------- utilidades ----------
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-webhook-secret",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const resposta = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });

class ErroHttp extends Error {
  constructor(public status: number, msg: string) { super(msg); }
}

function normalizarZap(v: unknown): string | null {
  let d = String(v ?? "").replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) d = "55" + d;
  return d.length === 12 || d.length === 13 ? d : null;
}

const primeiroNome = (n: string) => n.trim().split(/\s+/)[0];

const formatarData = (iso: string) =>
  new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });

// Estado "real" do cartão (considera ciclo vencido)
// deno-lint-ignore no-explicit-any
function estado(c: any) {
  const vencido = c.validade && new Date(c.validade) < new Date();
  return {
    carimbos: vencido ? 0 : c.carimbos,
    meta: c.meta,
    completo: !vencido && c.status === "completo",
    validade: vencido ? null : c.validade,
  };
}

// deno-lint-ignore no-explicit-any
function dadosPublicos(c: any, saveUrl: string | null) {
  const e = estado(c);
  return {
    codigo: c.codigo,
    nome: primeiroNome(c.nome),
    carimbos: e.carimbos,
    meta: e.meta,
    completo: e.completo,
    validade: e.validade,
    saveUrl,
  };
}

async function exigirLogin(req: Request) {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user) throw new ErroHttp(401, "Faça login no gestao para continuar");
}

// deno-lint-ignore no-explicit-any
async function buscarCartao(campo: string, valor: string): Promise<any> {
  const { data, error } = await db.from("fidelidade_cartoes").select("*").eq(campo, valor).maybeSingle();
  if (error) throw new ErroHttp(500, error.message);
  return data;
}

// ---------- Google: autenticação ----------
let chaveCache: CryptoKey | null = null;
let tokenCache: { token: string; exp: number } | null = null;

async function chave() {
  if (!chaveCache) chaveCache = await importPKCS8(SA.private_key, "RS256");
  return chaveCache;
}

async function tokenGoogle(): Promise<string> {
  const agora = Math.floor(Date.now() / 1000);
  if (tokenCache && tokenCache.exp - 60 > agora) return tokenCache.token;

  const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/wallet_object.issuer" })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(SA.client_email)
    .setAudience("https://oauth2.googleapis.com/token")
    .setIssuedAt(agora)
    .setExpirationTime(agora + 3600)
    .sign(await chave());

  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error("Login no Google falhou: " + JSON.stringify(d));
  tokenCache = { token: d.access_token, exp: agora + d.expires_in };
  return d.access_token;
}

async function google(method: string, caminho: string, body?: unknown) {
  const r = await fetch(WALLET + caminho, {
    method,
    headers: { Authorization: `Bearer ${await tokenGoogle()}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const texto = await r.text();
  let data = null;
  try { data = texto ? JSON.parse(texto) : null; } catch { data = texto; }
  return { ok: r.ok, status: r.status, data };
}

// ---------- Google: classe (o "modelo" do cartão) ----------
let classeOk = false;

function dadosClasse() {
  return {
    issuerName: "Mundana",
    programName: "Ritual de Recompensas",
    programLogo: imagem("logo-redondo.png", "Mundana"),
    wideProgramLogo: imagem("logo-horizontal.png", "Mundana"),
    hexBackgroundColor: COR_FUNDO,
    // Frente do cartão: validade ao lado dos carimbos
    classTemplateInfo: {
      cardTemplateOverride: {
        cardRowTemplateInfos: [
          {
            twoItems: {
              startItem: { firstValue: { fields: [{ fieldPath: "object.textModulesData['carimbos']" }] } },
              endItem: { firstValue: { fields: [{ fieldPath: "object.textModulesData['valido_ate']" }] } },
            },
          },
        ],
      },
    },
  };
}

async function garantirClasse() {
  if (classeOk) return;
  const desejado = dadosClasse();
  const existe = await google("GET", `/loyaltyClass/${CLASS_ID}`);
  if (existe.ok) {
    // Atualiza o modelo se mudou a versão das imagens ou a cor
    // deno-lint-ignore no-explicit-any
    const atual = existe.data as any;
    const mudou =
      atual?.wideProgramLogo?.sourceUri?.uri !== desejado.wideProgramLogo.sourceUri.uri ||
      atual?.programLogo?.sourceUri?.uri !== desejado.programLogo.sourceUri.uri ||
      (atual?.hexBackgroundColor ?? "").toLowerCase() !== COR_FUNDO.toLowerCase();
    if (mudou) {
      const up = await google("PATCH", `/loyaltyClass/${CLASS_ID}`, { ...desejado, reviewStatus: "UNDER_REVIEW" });
      if (!up.ok) throw new Error("Atualizar modelo: " + JSON.stringify(up.data));
    }
  } else {
    if (existe.status !== 404) throw new Error("Classe: " + JSON.stringify(existe.data));
    const criada = await google("POST", "/loyaltyClass", {
      id: CLASS_ID,
      ...desejado,
      countryCode: "BR",
      reviewStatus: "UNDER_REVIEW",
    });
    if (!criada.ok && criada.status !== 409) throw new Error("Criar classe: " + JSON.stringify(criada.data));
  }
  classeOk = true;
}

// ---------- Google: objeto (o cartão de cada cliente) ----------
// deno-lint-ignore no-explicit-any
function objetoGoogle(c: any) {
  const e = estado(c);
  const faltam = e.meta - e.carimbos;
  const links = [{ id: "loja", uri: "https://mundana.com.br", description: "Loja Mundana" }];
  if (CARTAO_URL) links.unshift({ id: "cartao", uri: `${CARTAO_URL}?c=${c.codigo}`, description: "Ver meu cartão" });
  const faixa = Math.max(0, Math.min(5, e.carimbos));

  return {
    id: `${ISSUER}.${c.codigo}`,
    classId: CLASS_ID,
    state: c.status === "cancelado" ? "INACTIVE" : "ACTIVE",
    accountId: c.codigo.slice(0, 6).toUpperCase(),
    accountName: c.nome,
    loyaltyPoints: { label: "Carimbos", balance: { string: `${e.carimbos} de ${e.meta}` } },
    heroImage: imagem(`carimbos-${faixa}.png`, `${e.carimbos} de ${e.meta} carimbos`),
    barcode: { type: "QR_CODE", value: c.codigo, alternateText: c.codigo.slice(0, 6).toUpperCase() },
    textModulesData: [
      {
        id: "carimbos",
        header: "Carimbos",
        body: `${e.carimbos} de ${e.meta}`,
      },
      {
        id: "valido_ate",
        header: "Válido até",
        body: e.validade ? formatarData(e.validade) : "6 meses após o 1º carimbo",
      },
      {
        id: "mimo",
        header: "Seu mimo",
        body: e.completo
          ? "Cartão completo! Fale com a gente pra resgatar sua manteiga ou body splash."
          : `Faltam ${faltam} ${faltam === 1 ? "carimbo" : "carimbos"} pra ganhar uma manteiga ou body splash.`,
      },
      {
        id: "validade",
        header: "Validade",
        body: e.validade
          ? `Seus carimbos valem até ${formatarData(e.validade)}.`
          : "Os 6 meses começam a contar no seu primeiro carimbo.",
      },
      {
        id: "regra",
        header: "Como funciona",
        body: "Cada compra vale 1 carimbo. Com 5 carimbos, o mimo é seu.",
      },
    ],
    linksModuleData: { uris: links },
  };
}

// Cria ou atualiza o cartão no Google. Nunca derruba a operação principal.
// deno-lint-ignore no-explicit-any
async function sincronizarGoogle(c: any): Promise<string | null> {
  try {
    await garantirClasse();
    const obj = objetoGoogle(c);
    const ins = await google("POST", "/loyaltyObject", obj);
    if (ins.status === 409) {
      const up = await google("PUT", `/loyaltyObject/${obj.id}`, obj);
      if (!up.ok) throw new Error("Atualizar cartão: " + JSON.stringify(up.data));
    } else if (!ins.ok) {
      throw new Error("Criar cartão: " + JSON.stringify(ins.data));
    }
    if (c.google_object_id !== obj.id) {
      await db.from("fidelidade_cartoes").update({ google_object_id: obj.id }).eq("id", c.id);
    }
    return null;
  } catch (e) {
    console.error(e);
    return (e as Error).message;
  }
}

// Notificação no celular (aparece na tela de bloqueio do Android)
// deno-lint-ignore no-explicit-any
async function avisarCliente(c: any, titulo: string, texto: string) {
  try {
    await google("POST", `/loyaltyObject/${ISSUER}.${c.codigo}/addMessage`, {
      message: { id: `m${Date.now()}`, header: titulo, body: texto, messageType: "TEXT_AND_NOTIFY" },
    });
  } catch (e) {
    console.error(e);
  }
}

// deno-lint-ignore no-explicit-any
async function linkSalvar(c: any): Promise<string | null> {
  try {
    const jwt = await new SignJWT({
      origins: [],
      typ: "savetowallet",
      payload: { loyaltyObjects: [{ id: `${ISSUER}.${c.codigo}` }] },
    })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(SA.client_email)
      .setAudience("google")
      .setIssuedAt()
      .sign(await chave());
    return `https://pay.google.com/gp/v/save/${jwt}`;
  } catch (e) {
    console.error(e);
    return null;
  }
}

// ---------- ações ----------

// Pública: a cliente cria (ou recupera) o próprio cartão
// deno-lint-ignore no-explicit-any
async function criarPelaCliente(b: any) {
  const nome = String(b.nome ?? "").trim().slice(0, 80);
  const whatsapp = normalizarZap(b.whatsapp);
  const email = String(b.email ?? "").trim().toLowerCase().slice(0, 120) || null;
  if (!nome) throw new ErroHttp(400, "Informe seu nome");
  if (!whatsapp) throw new ErroHttp(400, "WhatsApp inválido. Use DDD + número.");

  let c = await buscarCartao("whatsapp", whatsapp);
  if (c) {
    // Só devolve um cartão existente se o e-mail bater (protege os dados da cliente)
    if (c.email && email && c.email.toLowerCase() !== email) {
      throw new ErroHttp(409, "Já existe um cartão com esse WhatsApp. Fale com a gente pelo WhatsApp que a gente te ajuda.");
    }
    if (c.email && !email) {
      throw new ErroHttp(409, "Já existe um cartão com esse WhatsApp. Informe o mesmo e-mail do cadastro.");
    }
    if (!c.email && email) {
      await db.from("fidelidade_cartoes").update({ email, updated_at: new Date().toISOString() }).eq("id", c.id);
      c.email = email;
    }
  } else {
    const { data, error } = await db.from("fidelidade_cartoes")
      .insert({ nome, whatsapp, email, origem: "site" }).select("*").single();
    if (error) throw new ErroHttp(500, error.message);
    c = data;
  }

  const erroGoogle = await sincronizarGoogle(c);
  const saveUrl = erroGoogle ? null : await linkSalvar(c);
  return dadosPublicos(c, saveUrl);
}

// Gestao: cria cartão manualmente (inclusive migração do Favecard)
// deno-lint-ignore no-explicit-any
async function criarPeloGestao(b: any) {
  const nome = String(b.nome ?? "").trim().slice(0, 80);
  const whatsapp = normalizarZap(b.whatsapp);
  const email = String(b.email ?? "").trim().toLowerCase() || null;
  const iniciais = Math.max(0, Math.min(5, parseInt(b.carimbos_iniciais ?? 0) || 0));
  const origem = ["gestao", "favecard"].includes(b.origem) ? b.origem : "gestao";
  if (!nome) throw new ErroHttp(400, "Informe o nome");
  if (!whatsapp) throw new ErroHttp(400, "WhatsApp inválido");
  if (await buscarCartao("whatsapp", whatsapp)) throw new ErroHttp(409, "Já existe cartão com esse WhatsApp");

  const inicio = iniciais > 0 ? new Date(b.ciclo_inicio || Date.now()) : null;
  const validade = inicio ? new Date(inicio) : null;
  if (validade) validade.setMonth(validade.getMonth() + 6);

  const { data: c, error } = await db.from("fidelidade_cartoes").insert({
    nome, whatsapp, email, origem,
    carimbos: iniciais,
    status: iniciais >= 5 ? "completo" : "ativo",
    ciclo_inicio: inicio?.toISOString() ?? null,
    validade: validade?.toISOString() ?? null,
  }).select("*").single();
  if (error) throw new ErroHttp(500, error.message);

  if (iniciais > 0) {
    await db.from("fidelidade_movimentos").insert({
      cartao_id: c.id, tipo: "migracao", quantidade: iniciais, canal: origem,
      observacao: `Saldo inicial (${origem})`,
    });
  }

  const erroGoogle = await sincronizarGoogle(c);
  return { cartao: c, saveUrl: erroGoogle ? null : await linkSalvar(c), erroGoogle };
}

// deno-lint-ignore no-explicit-any
async function carimbar(b: any) {
  const { data: c, error } = await db.rpc("fidelidade_dar_carimbo", {
    p_cartao: b.cartao_id,
    p_canal: b.canal ?? "manual",
    p_pedido: b.pedido ?? null,
    p_obs: b.obs ?? null,
  });
  if (error) throw new ErroHttp(400, error.message);

  const erroGoogle = await sincronizarGoogle(c);
  if (!erroGoogle) {
    if (c.status === "completo") {
      await avisarCliente(c, "Seu mimo chegou!", "Você completou o cartão Mundana. Fale com a gente pra escolher sua manteiga ou body splash.");
    } else {
      const faltam = c.meta - c.carimbos;
      await avisarCliente(c, "Novo carimbo!", `Agora você tem ${c.carimbos} de ${c.meta}. Faltam ${faltam} pro seu mimo.`);
    }
  }
  return { cartao: c, erroGoogle };
}

// deno-lint-ignore no-explicit-any
async function resgatar(b: any) {
  const { data: c, error } = await db.rpc("fidelidade_resgatar", {
    p_cartao: b.cartao_id,
    p_obs: b.obs ?? null,
  });
  if (error) throw new ErroHttp(400, error.message);

  const erroGoogle = await sincronizarGoogle(c);
  if (!erroGoogle) {
    await avisarCliente(c, "Mimo resgatado", "Aproveita! Seu cartão já está pronto pra um novo ciclo.");
  }
  return { cartao: c, erroGoogle };
}

// deno-lint-ignore no-explicit-any
async function sincronizar(b: any) {
  const c = await buscarCartao("id", b.cartao_id);
  if (!c) throw new ErroHttp(404, "Cartão não encontrado");
  const erroGoogle = await sincronizarGoogle(c);
  return { cartao: c, erroGoogle };
}

// Make/NuvemShop: pedido pago -> carimbo automático (cria o cartão se não existir)
// deno-lint-ignore no-explicit-any
async function pedidoPago(req: Request, b: any) {
  if (!WEBHOOK_SECRET || req.headers.get("x-webhook-secret") !== WEBHOOK_SECRET) {
    throw new ErroHttp(401, "Senha do webhook inválida");
  }
  const pedido = String(b.pedido ?? "").trim();
  const nome = String(b.nome ?? "").trim().slice(0, 80) || "Cliente Mundana";
  const whatsapp = normalizarZap(b.whatsapp);
  const email = String(b.email ?? "").trim().toLowerCase().slice(0, 120) || null;
  if (!pedido) throw new ErroHttp(400, "Número do pedido faltando");
  if (!whatsapp && !email) throw new ErroHttp(400, "Pedido sem WhatsApp e sem e-mail");

  // Procura o cartão: primeiro pelo WhatsApp, depois pelo e-mail
  let c = whatsapp ? await buscarCartao("whatsapp", whatsapp) : null;
  if (!c && email) {
    const { data } = await db.from("fidelidade_cartoes").select("*").ilike("email", email).limit(1);
    c = data?.[0] ?? null;
  }
  let criado = false;
  if (!c) {
    if (!whatsapp) return { ok: true, resultado: "sem_whatsapp", mensagem: "Cliente sem cartão e sem WhatsApp no pedido" };
    const { data, error } = await db.from("fidelidade_cartoes")
      .insert({ nome, whatsapp, email, origem: "site" }).select("*").single();
    if (error) throw new ErroHttp(500, error.message);
    c = data;
    criado = true;
  }
  if (c.status === "cancelado") return { ok: true, resultado: "cancelado", cartao_id: c.id };

  const { data: atualizado, error } = await db.rpc("fidelidade_dar_carimbo", {
    p_cartao: c.id, p_canal: "site", p_pedido: pedido, p_obs: "Automático (NuvemShop)",
  });
  if (error) {
    if (/duplicate|unique/i.test(error.message)) return { ok: true, resultado: "ja_carimbado", cartao_id: c.id };
    if (/completo/i.test(error.message)) return { ok: true, resultado: "aguardando_resgate", cartao_id: c.id };
    throw new ErroHttp(400, error.message);
  }

  const erroGoogle = await sincronizarGoogle(atualizado);
  if (!erroGoogle) {
    if (atualizado.status === "completo") {
      await avisarCliente(atualizado, "Seu mimo chegou!", "Você completou o cartão Mundana. Fale com a gente pra escolher sua manteiga ou body splash.");
    } else {
      const faltam = atualizado.meta - atualizado.carimbos;
      await avisarCliente(atualizado, "Novo carimbo!", `Agora você tem ${atualizado.carimbos} de ${atualizado.meta}. Faltam ${faltam} pro seu mimo.`);
    }
  }
  return {
    ok: true,
    resultado: criado ? "cartao_criado_e_carimbado" : "carimbado",
    cartao_id: atualizado.id,
    carimbos: atualizado.carimbos,
    completo: atualizado.status === "completo",
    link_cartao: CARTAO_URL ? `${CARTAO_URL}/?c=${atualizado.codigo}` : null,
  };
}

// ---------- roteador ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    // GET ?c=CODIGO -> dados do cartão para a página web
    if (req.method === "GET") {
      const codigo = new URL(req.url).searchParams.get("c") ?? "";
      if (!/^[0-9a-f]{18}$/.test(codigo)) throw new ErroHttp(400, "Cartão inválido");
      const c = await buscarCartao("codigo", codigo);
      if (!c || c.status === "cancelado") throw new ErroHttp(404, "Cartão não encontrado");
      return resposta(dadosPublicos(c, await linkSalvar(c)));
    }

    if (req.method !== "POST") throw new ErroHttp(405, "Método não permitido");
    const b = await req.json().catch(() => ({}));

    switch (b.acao) {
      case "criar":
        return resposta(await criarPelaCliente(b));
      case "criar_admin":
        await exigirLogin(req);
        return resposta(await criarPeloGestao(b));
      case "carimbar":
        await exigirLogin(req);
        return resposta(await carimbar(b));
      case "resgatar":
        await exigirLogin(req);
        return resposta(await resgatar(b));
      case "pedido_pago":
        return resposta(await pedidoPago(req, b));
      case "sincronizar":
        await exigirLogin(req);
        return resposta(await sincronizar(b));
      default:
        throw new ErroHttp(400, "Ação desconhecida");
    }
  } catch (e) {
    const status = e instanceof ErroHttp ? e.status : 500;
    console.error(e);
    return resposta({ erro: (e as Error).message }, status);
  }
});