// =========================================================
// Mundana Gestão | Módulo Fidelidade (Ritual de Recompensas)
// Arquivo separado: carregado no fim do index.html
// Usa login do Supabase (só quem tem usuário entra neste módulo)
// =========================================================
(function () {
  const FUNC_URL = SUPABASE_URL + '/functions/v1/fidelidade';
  const SESS_KEY = 'mundana_fid_sessao';
  const META = 5;
  const MIMOS = ['Manteiga Corporal', 'Body Splash'];
  const LINHAS = ['Copacabana Glow', 'Boreal Mist', 'Urban Shine', 'Bora Breeze', 'Coco Blanc', 'Moon Milk', 'Caramel Nut'];
  const CANAIS = { manual: 'Manual', site: 'Site', whatsapp: 'WhatsApp', shopee: 'Shopee', tiktok: 'TikTok', presencial: 'Presencial', favecard: 'Favecard', gestao: 'Gestão' };

  // ---------- ícone e menu ----------
  I.fidelidade = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="5" width="20" height="14" rx="2.5"/><circle cx="7.5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="16.5" cy="12" r="1.6"/></svg>';
  I.gift = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5"/></svg>';
  I.logout = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>';

  const modCliente = NAV.find(m => m.module === 'Cliente');
  if (modCliente && !modCliente.items.some(i => i.id === 'fidelidade')) {
    modCliente.items.push({ id: 'fidelidade', label: 'Fidelidade', icon: 'fidelidade' });
  }

  const _render = window.render;
  window.render = function () {
    if (S.page === 'fidelidade') {
      rFidelidade();
      try { renderTopBar(); } catch (e) {}
      return;
    }
    return _render.apply(this, arguments);
  };

  Object.assign(S, { fidFiltro: 'todos', fidBusca: '' });
  let cartoes = [];
  let mov30 = [];

  // ---------- utilidades ----------
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtData = iso => iso ? new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '-';
  const fmtZap = z => {
    const d = String(z || '').replace(/\D/g, '').replace(/^55/, '');
    return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : z;
  };
  function estado(c) {
    const vencido = c.validade && new Date(c.validade) < new Date();
    return {
      carimbos: vencido ? 0 : c.carimbos,
      completo: !vencido && c.status === 'completo',
      validade: vencido ? null : c.validade,
      vencido: !!vencido && c.carimbos > 0,
      venceEmDias: c.validade && !vencido ? Math.ceil((new Date(c.validade) - Date.now()) / 86400000) : null,
    };
  }

  // ---------- sessão (login do Supabase) ----------
  function sessao() { try { return JSON.parse(localStorage.getItem(SESS_KEY) || 'null'); } catch { return null; } }
  function salvarSessao(d) {
    localStorage.setItem(SESS_KEY, JSON.stringify({
      access_token: d.access_token, refresh_token: d.refresh_token,
      expira: Date.now() + (d.expires_in || 3600) * 1000, email: d.user?.email,
    }));
  }
  async function authReq(grant, body) {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=${grant}`, {
      method: 'POST', headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error_description || d.msg || 'Não foi possível entrar');
    salvarSessao(d);
    return d;
  }
  async function token() {
    const s = sessao();
    if (!s) return null;
    if (Date.now() < s.expira - 60000) return s.access_token;
    try { await authReq('refresh_token', { refresh_token: s.refresh_token }); return sessao().access_token; }
    catch { localStorage.removeItem(SESS_KEY); return null; }
  }
  window.fidEntrar = async function () {
    const email = document.getElementById('fidEmail').value.trim();
    const senha = document.getElementById('fidSenha').value;
    const erro = document.getElementById('fidLoginErro');
    erro.textContent = '';
    if (!email || !senha) { erro.textContent = 'Preencha e-mail e senha'; return; }
    try { await authReq('password', { email, password: senha }); rFidelidade(); }
    catch (e) { erro.textContent = e.message === 'Invalid login credentials' ? 'E-mail ou senha incorretos' : e.message; }
  };
  window.fidSair = function () { localStorage.removeItem(SESS_KEY); cartoes = []; rFidelidade(); };

  // ---------- acesso a dados ----------
  async function rest(caminho, opts = {}) {
    const t = await token();
    if (!t) throw new Error('SEM_LOGIN');
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, {
      method: opts.method || 'GET',
      headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json', Prefer: opts.prefer || 'return=representation' },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    if (r.status === 401) { localStorage.removeItem(SESS_KEY); throw new Error('SEM_LOGIN'); }
    const d = await r.json().catch(() => null);
    if (!r.ok) throw new Error(d?.message || 'Erro ao acessar o banco');
    return d;
  }
  async function funcao(body) {
    const t = await token();
    if (!t) throw new Error('SEM_LOGIN');
    const r = await fetch(FUNC_URL, {
      method: 'POST', headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401) { localStorage.removeItem(SESS_KEY); throw new Error('SEM_LOGIN'); }
    if (!r.ok) throw new Error(d.erro || 'Erro na operação');
    if (d.erroGoogle) toast('Salvo, mas o Google Wallet não atualizou agora');
    return d;
  }
  async function linkCartao(codigo) {
    const r = await fetch(`${FUNC_URL}?c=${codigo}`, { headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY } });
    const d = await r.json().catch(() => ({}));
    return d.saveUrl || null;
  }
  function tratarErro(e) {
    if (e.message === 'SEM_LOGIN') { toast('Sua sessão expirou. Entre de novo.'); rFidelidade(); return; }
    toast(e.message);
  }

  // ---------- tela ----------
  function telaLogin() {
    document.getElementById('content').innerHTML = `
      <div class="page-header anim"><div class="page-header-left"><h2>Fidelidade</h2><p>Ritual de Recompensas</p></div></div>
      <div class="card anim d1" style="max-width:380px;margin:40px auto;padding:28px 30px">
        <div style="width:44px;height:44px;border-radius:var(--radius-sm);background:var(--lavanda-pale);color:var(--violeta-suave);display:flex;align-items:center;justify-content:center;margin-bottom:14px"><span style="width:22px;height:22px">${I.fidelidade}</span></div>
        <h3 style="font-size:16px;font-weight:700;margin-bottom:4px">Entrar</h3>
        <p style="font-size:12.5px;color:var(--text-muted);margin-bottom:18px">Este módulo guarda dados das clientes, então pede login.</p>
        <div class="form-group"><label class="form-label">E-mail</label><input class="form-input" id="fidEmail" type="email" autocomplete="username"></div>
        <div class="form-group"><label class="form-label">Senha</label><input class="form-input" id="fidSenha" type="password" autocomplete="current-password" onkeydown="if(event.key==='Enter')fidEntrar()"></div>
        <div id="fidLoginErro" style="color:var(--rosa-antigo);font-size:12px;min-height:18px;margin-bottom:6px"></div>
        <button class="btn btn-primary" style="width:100%;justify-content:center" onclick="fidEntrar()">Entrar</button>
      </div>`;
  }

  function bolinhas(n, tam = 14) {
    let h = '';
    for (let i = 0; i < META; i++) {
      const on = i < n, mimo = i === META - 1;
      const cor = mimo ? 'var(--rosa-antigo)' : 'var(--lavanda)';
      h += `<span style="width:${tam}px;height:${tam}px;border-radius:50%;display:inline-block;margin-right:4px;${on ? `background:${cor}` : `border:1.5px solid ${cor}`}"></span>`;
    }
    return `<span style="display:inline-flex;align-items:center">${h}</span>`;
  }

  function filtrar(lista) {
    const q = S.fidBusca.toLowerCase().trim();
    const qd = q.replace(/\D/g, '');
    return lista.filter(c => {
      if (c.status === 'cancelado' && S.fidFiltro !== 'cancelados') return false;
      const e = estado(c);
      if (S.fidFiltro === 'completos' && !e.completo) return false;
      if (S.fidFiltro === 'perto' && !(e.carimbos >= META - 2 && !e.completo)) return false;
      if (S.fidFiltro === 'vencendo' && !(e.venceEmDias !== null && e.venceEmDias <= 30 && e.carimbos > 0)) return false;
      if (S.fidFiltro === 'cancelados' && c.status !== 'cancelado') return false;
      if (!q) return true;
      return (c.nome || '').toLowerCase().includes(q) || (c.email || '').toLowerCase().includes(q) ||
        (qd && (c.whatsapp || '').includes(qd)) || (c.codigo || '').toLowerCase().startsWith(q);
    });
  }

  async function rFidelidade() {
    if (!(await token())) { telaLogin(); return; }
    const content = document.getElementById('content');
    if (!cartoes.length) content.innerHTML = `<div class="page-header anim"><div class="page-header-left"><h2>Fidelidade</h2><p>Carregando cartões...</p></div></div>`;
    try {
      cartoes = await rest('fidelidade_cartoes?select=*&order=updated_at.desc');
    } catch (e) {
      if (e.message === 'SEM_LOGIN') { telaLogin(); return; }
      content.innerHTML = `<div class="empty-state"><h3>Não consegui carregar os cartões</h3><p>${esc(e.message)}</p></div>`;
      return;
    }
    mov30 = [];
    try {
      const desde = new Date(Date.now() - 30 * 86400000).toISOString();
      mov30 = await rest(`fidelidade_movimentos?select=tipo,quantidade&created_at=gte.${desde}`);
    } catch (e) {}
    desenhar();
  }

  function desenhar() {
    const ativos = cartoes.filter(c => c.status !== 'cancelado');
    const est = ativos.map(estado);
    const completos = est.filter(e => e.completo).length;
    const perto = est.filter(e => e.carimbos >= META - 2 && !e.completo).length;
    const vencendo = est.filter(e => e.venceEmDias !== null && e.venceEmDias <= 30 && e.carimbos > 0).length;
    const carimbos30 = (mov30 || []).filter(m => m.tipo === 'carimbo').length;
    const lista = filtrar(cartoes);
    const s = sessao();

    const chip = (id, label, n) => `<span class="folder-chip ${S.fidFiltro === id ? 'active' : ''}" style="${S.fidFiltro === id ? 'background:var(--carvao);color:#fff' : ''}" onclick="S.fidFiltro='${id}';fidRedesenhar()">${label}${n !== undefined ? ` <span class="count">${n}</span>` : ''}</span>`;

    document.getElementById('content').innerHTML = `
      <div class="page-header anim">
        <div class="page-header-left"><h2>Fidelidade</h2><p>Ritual de Recompensas · ${ativos.length} cartão${ativos.length !== 1 ? 'ões' : ''} ativo${ativos.length !== 1 ? 's' : ''}</p></div>
        <div class="page-header-actions">
          <div class="search-box">${I.search}<input class="form-input" id="fidBusca" placeholder="Nome, WhatsApp, código..." value="${esc(S.fidBusca)}" oninput="S.fidBusca=this.value;fidRedesenharLista()" style="width:220px"></div>
          <button class="btn btn-secondary btn-sm" onclick="fidExportar()">${I.download} CSV</button>
          <button class="btn btn-primary" onclick="fidNovo()">${I.plus} Novo cartão</button>
          <button class="btn btn-ghost btn-sm" title="Sair (${esc(s?.email || '')})" onclick="fidSair()">${I.logout}</button>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin-bottom:22px">
        <div class="stat-card stat-lavanda anim d1"><div class="stat-deco"></div><div class="stat-icon">${I.fidelidade}</div><div class="stat-value">${ativos.length}</div><div class="stat-label">Cartões ativos</div></div>
        <div class="stat-card stat-oliva anim d2"><div class="stat-deco"></div><div class="stat-icon">${I.check}</div><div class="stat-value">${carimbos30}</div><div class="stat-label">Carimbos em 30 dias</div></div>
        <div class="stat-card stat-rose anim d3" style="cursor:pointer" onclick="S.fidFiltro='completos';fidRedesenhar()"><div class="stat-deco"></div><div class="stat-icon">${I.gift}</div><div class="stat-value">${completos}</div><div class="stat-label">Mimos a resgatar</div></div>
        <div class="stat-card stat-sol anim d4" style="cursor:pointer" onclick="S.fidFiltro='vencendo';fidRedesenhar()"><div class="stat-deco"></div><div class="stat-icon">${I.clock}</div><div class="stat-value">${vencendo}</div><div class="stat-label">Vencem em 30 dias</div></div>
      </div>

      <div style="display:flex;align-items:center;gap:6px;margin-bottom:16px;flex-wrap:wrap" class="anim d2">
        ${chip('todos', 'Todos')}${chip('perto', 'Perto do mimo', perto)}${chip('completos', 'Completos', completos)}${chip('vencendo', 'Vencendo', vencendo)}${chip('cancelados', 'Cancelados')}
      </div>

      <div id="fidLista">${htmlLista(lista)}</div>`;
  }

  function htmlLista(lista) {
    if (!lista.length) {
      return `<div class="empty-state anim d2"><div class="empty-icon">${I.fidelidade}</div><h3>${cartoes.length ? 'Nenhum cartão encontrado' : 'Nenhum cartão ainda'}</h3><p>${cartoes.length ? 'Tente outro filtro ou busca' : 'Cadastre o primeiro cartão ou peça pra cliente criar o dela'}</p></div>`;
    }
    return `<div class="card anim d2"><div class="table-wrapper"><table><thead><tr><th>Cliente</th><th>WhatsApp</th><th>Carimbos</th><th>Validade</th><th>Origem</th><th style="text-align:right">Ações</th></tr></thead><tbody>
      ${lista.map(c => {
        const e = estado(c);
        const cancelado = c.status === 'cancelado';
        const validade = cancelado ? '<span style="color:var(--text-muted)">Cancelado</span>'
          : e.vencido ? '<span style="color:var(--rosa-antigo);font-weight:600">Venceu</span>'
          : e.validade ? `${fmtData(e.validade)}${e.venceEmDias <= 30 ? ` <span class="badge badge-rose" style="padding:2px 8px;font-size:10px">${e.venceEmDias}d</span>` : ''}`
          : '<span style="color:var(--text-muted)">-</span>';
        return `<tr>
          <td style="cursor:pointer" onclick="fidDetalhe('${c.id}')"><strong>${esc(c.nome)}</strong><div style="font-size:11px;color:var(--text-muted)">${esc(c.email || '')} · ${esc((c.codigo || '').slice(0, 6).toUpperCase())}</div></td>
          <td><a href="https://wa.me/${esc(c.whatsapp)}" target="_blank" style="color:var(--oliva);text-decoration:none">${esc(fmtZap(c.whatsapp))}</a></td>
          <td>${bolinhas(e.carimbos)} <span style="font-size:12px;font-weight:700;margin-left:4px">${e.carimbos}/${META}</span>${e.completo ? ' <span class="badge badge-rose" style="padding:2px 8px;font-size:10px">Mimo!</span>' : ''}</td>
          <td>${validade}</td>
          <td><span class="badge badge-lavanda" style="padding:2px 10px;font-size:10px">${esc(CANAIS[c.origem] || c.origem)}</span></td>
          <td style="text-align:right;white-space:nowrap">
            ${cancelado ? '' : e.completo
              ? `<button class="btn btn-sm btn-primary" onclick="fidResgatar('${c.id}')">${I.gift} Resgatar</button>`
              : `<button class="btn btn-sm btn-primary" onclick="fidCarimbar('${c.id}')">${I.plus} Carimbo</button>`}
            <button class="btn btn-sm btn-secondary" onclick="fidDetalhe('${c.id}')">${I.eye}</button>
          </td>
        </tr>`;
      }).join('')}
    </tbody></table></div></div>`;
  }

  window.fidRedesenhar = () => desenhar();
  window.fidRedesenharLista = () => { document.getElementById('fidLista').innerHTML = htmlLista(filtrar(cartoes)); };
  const acharCartao = id => cartoes.find(c => c.id === id);

  // ---------- dar carimbo ----------
  window.fidCarimbar = function (id) {
    const c = acharCartao(id); if (!c) return;
    const e = estado(c);
    openModal('Dar carimbo', `
      <div style="background:var(--lavanda-pale);padding:12px 16px;border-radius:var(--radius-md);margin-bottom:16px">
        <div style="font-weight:700">${esc(c.nome)}</div>
        <div style="margin-top:6px">${bolinhas(e.carimbos, 16)} <span style="font-size:12px;margin-left:4px">${e.carimbos} → <strong>${e.carimbos + 1}</strong> de ${META}</span></div>
        ${e.vencido ? '<div style="font-size:12px;color:var(--rosa-antigo);margin-top:6px">O ciclo anterior venceu. Este carimbo começa um ciclo novo.</div>' : ''}
      </div>
      <div class="form-row form-row-2">
        <div class="form-group"><label class="form-label">Canal da compra</label><select class="form-select" id="fidCanal">${['whatsapp', 'site', 'shopee', 'tiktok', 'presencial', 'manual'].map(k => `<option value="${k}">${CANAIS[k]}</option>`).join('')}</select></div>
        <div class="form-group"><label class="form-label">Nº do pedido (opcional)</label><input class="form-input" id="fidPedido" placeholder="Ex.: 1234"></div>
      </div>
      <div class="form-group"><label class="form-label">Observação (opcional)</label><input class="form-input" id="fidObs"></div>
      <div id="fidErro" style="color:var(--rosa-antigo);font-size:12px;min-height:16px"></div>
    `, `<button class="btn btn-secondary" onclick="closeModal()">Cancelar</button><button class="btn btn-primary" id="fidBtnOk" onclick="fidConfirmarCarimbo('${id}')">${I.check} Dar carimbo</button>`);
  };
  window.fidConfirmarCarimbo = async function (id) {
    const btn = document.getElementById('fidBtnOk'); btn.disabled = true; btn.textContent = 'Salvando...';
    try {
      const d = await funcao({
        acao: 'carimbar', cartao_id: id,
        canal: document.getElementById('fidCanal').value,
        pedido: document.getElementById('fidPedido').value.trim() || null,
        obs: document.getElementById('fidObs').value.trim() || null,
      });
      closeModal();
      toast(d.cartao.status === 'completo' ? 'Cartão completo! Mimo liberado.' : `Carimbo dado: ${d.cartao.carimbos} de ${META}`);
      rFidelidade();
    } catch (e) {
      if (e.message === 'SEM_LOGIN') { closeModal(); tratarErro(e); return; }
      document.getElementById('fidErro').textContent = /duplicate|unique/i.test(e.message) ? 'Esse pedido já recebeu carimbo.' : e.message;
      btn.disabled = false; btn.innerHTML = `${I.check} Dar carimbo`;
    }
  };

  // ---------- resgatar mimo ----------
  window.fidResgatar = function (id) {
    const c = acharCartao(id); if (!c) return;
    openModal('Resgatar mimo', `
      <div style="background:var(--rose-pale);padding:12px 16px;border-radius:var(--radius-md);margin-bottom:16px">
        <div style="font-weight:700">${esc(c.nome)}</div>
        <div style="font-size:12px;color:var(--rosa-antigo);margin-top:4px">Cartão completo. Depois do resgate, ele volta pra 0 e começa um ciclo novo.</div>
      </div>
      <div class="form-row form-row-2">
        <div class="form-group"><label class="form-label">Mimo</label><select class="form-select" id="fidMimo">${MIMOS.map(m => `<option>${m}</option>`).join('')}</select></div>
        <div class="form-group"><label class="form-label">Linha</label><select class="form-select" id="fidLinha">${LINHAS.map(l => `<option>${l}</option>`).join('')}</select></div>
      </div>
      <div id="fidErro" style="color:var(--rosa-antigo);font-size:12px;min-height:16px"></div>
    `, `<button class="btn btn-secondary" onclick="closeModal()">Cancelar</button><button class="btn btn-primary" id="fidBtnOk" onclick="fidConfirmarResgate('${id}')">${I.gift} Confirmar resgate</button>`);
  };
  window.fidConfirmarResgate = async function (id) {
    const btn = document.getElementById('fidBtnOk'); btn.disabled = true; btn.textContent = 'Salvando...';
    try {
      await funcao({ acao: 'resgatar', cartao_id: id, obs: `${document.getElementById('fidMimo').value} ${document.getElementById('fidLinha').value}` });
      closeModal(); toast('Mimo resgatado'); rFidelidade();
    } catch (e) {
      if (e.message === 'SEM_LOGIN') { closeModal(); tratarErro(e); return; }
      document.getElementById('fidErro').textContent = e.message;
      btn.disabled = false; btn.innerHTML = `${I.gift} Confirmar resgate`;
    }
  };

  // ---------- novo cartão (inclui migração do Favecard) ----------
  window.fidNovo = function () {
    openModal('Novo cartão', `
      <div class="form-group"><label class="form-label">Nome da cliente</label><input class="form-input" id="fidNome"></div>
      <div class="form-row form-row-2">
        <div class="form-group"><label class="form-label">WhatsApp (com DDD)</label><input class="form-input" id="fidZap" placeholder="11 91234-5678"></div>
        <div class="form-group"><label class="form-label">E-mail (opcional)</label><input class="form-input" id="fidMail" type="email"></div>
      </div>
      <div class="form-row form-row-3">
        <div class="form-group"><label class="form-label">Origem</label><select class="form-select" id="fidOrigem" onchange="document.getElementById('fidMigra').style.display=this.value==='favecard'?'':'none'"><option value="gestao">Cadastro no gestão</option><option value="favecard">Migração do Favecard</option></select></div>
        <div class="form-group"><label class="form-label">Carimbos atuais</label><input class="form-input" id="fidIniciais" type="number" min="0" max="${META}" value="0"></div>
        <div class="form-group" id="fidMigra" style="display:none"><label class="form-label">Data do 1º carimbo</label><input class="form-input" id="fidInicio" type="date"></div>
      </div>
      <p style="font-size:11.5px;color:var(--text-muted)">A validade de 6 meses conta a partir do 1º carimbo. Na migração, use a data do 1º carimbo no Favecard pra manter o mesmo prazo.</p>
      <div id="fidErro" style="color:var(--rosa-antigo);font-size:12px;min-height:16px"></div>
    `, `<button class="btn btn-secondary" onclick="closeModal()">Cancelar</button><button class="btn btn-primary" id="fidBtnOk" onclick="fidSalvarNovo()">Criar cartão</button>`);
  };
  window.fidSalvarNovo = async function () {
    const erro = document.getElementById('fidErro');
    const nome = document.getElementById('fidNome').value.trim();
    const zap = document.getElementById('fidZap').value.replace(/\D/g, '');
    const iniciais = parseInt(document.getElementById('fidIniciais').value) || 0;
    if (!nome) { erro.textContent = 'Preencha o nome'; return; }
    if (zap.length < 10 || zap.length > 13) { erro.textContent = 'WhatsApp inválido. Use DDD + número.'; return; }
    if (iniciais < 0 || iniciais > META) { erro.textContent = `Carimbos entre 0 e ${META}`; return; }
    const btn = document.getElementById('fidBtnOk'); btn.disabled = true; btn.textContent = 'Criando...';
    try {
      const inicio = document.getElementById('fidInicio').value;
      const d = await funcao({
        acao: 'criar_admin', nome, whatsapp: zap,
        email: document.getElementById('fidMail').value.trim() || null,
        origem: document.getElementById('fidOrigem').value,
        carimbos_iniciais: iniciais,
        ciclo_inicio: inicio ? inicio + 'T12:00:00-03:00' : null,
      });
      closeModal(); toast('Cartão criado');
      await rFidelidade();
      fidDetalhe(d.cartao.id);
    } catch (e) {
      if (e.message === 'SEM_LOGIN') { closeModal(); tratarErro(e); return; }
      erro.textContent = e.message; btn.disabled = false; btn.textContent = 'Criar cartão';
    }
  };

  // ---------- detalhe + histórico + enviar link ----------
  window.fidDetalhe = async function (id) {
    const c = acharCartao(id); if (!c) return;
    const e = estado(c);
    openModal(c.nome, `<div style="padding:20px;text-align:center;color:var(--text-muted)">Carregando...</div>`, '', true);
    let movs = [];
    try { movs = await rest(`fidelidade_movimentos?cartao_id=eq.${id}&select=*&order=created_at.desc&limit=50`); } catch (err) {}
    const ROT = { carimbo: 'Carimbo', resgate: 'Resgate', ajuste: 'Ajuste', expiracao: 'Ciclo vencido', migracao: 'Saldo inicial' };
    document.getElementById('modalBody').innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin-bottom:18px">
        <div><div class="form-label">WhatsApp</div><div><a href="https://wa.me/${esc(c.whatsapp)}" target="_blank" style="color:var(--oliva)">${esc(fmtZap(c.whatsapp))}</a></div></div>
        <div><div class="form-label">E-mail</div><div>${esc(c.email || '-')}</div></div>
        <div><div class="form-label">Código</div><div style="font-family:monospace;font-weight:700">${esc((c.codigo || '').slice(0, 6).toUpperCase())}</div></div>
        <div><div class="form-label">Mimos resgatados</div><div>${c.total_resgates || 0}</div></div>
      </div>
      <div style="background:var(--bg-warm);border-radius:var(--radius-md);padding:14px 18px;margin-bottom:18px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
        <div>${bolinhas(e.carimbos, 20)} <strong style="margin-left:6px">${e.carimbos} de ${META}</strong></div>
        <div style="font-size:12px;color:var(--text-secondary)">${e.validade ? 'Válido até ' + fmtData(e.validade) : e.vencido ? 'Ciclo vencido' : 'Validade começa no 1º carimbo'}</div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:20px">
        <button class="btn btn-sm btn-secondary" onclick="fidEnviarLink('${c.id}')">${I.chat} Enviar cartão no WhatsApp</button>
        <button class="btn btn-sm btn-secondary" onclick="fidCopiarLink('${c.id}')">${I.copy} Copiar link do Google Wallet</button>
        <button class="btn btn-sm btn-secondary" onclick="fidEditar('${c.id}')">${I.edit} Editar dados</button>
        ${c.status !== 'cancelado' ? `<button class="btn btn-sm btn-ghost" style="color:var(--rosa-antigo)" onclick="fidCancelar('${c.id}')">${I.trash} Cancelar cartão</button>` : ''}
      </div>
      <div class="form-label" style="margin-bottom:8px">Histórico</div>
      ${movs.length ? `<div class="table-wrapper"><table><thead><tr><th>Data</th><th>Movimento</th><th>Canal</th><th>Pedido</th><th>Obs</th></tr></thead><tbody>
        ${movs.map(m => `<tr><td>${new Date(m.created_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })}</td><td><strong>${ROT[m.tipo] || m.tipo}</strong> <span style="color:var(--text-muted)">(${m.quantidade > 0 ? '+' : ''}${m.quantidade})</span></td><td>${esc(CANAIS[m.canal] || m.canal || '-')}</td><td>${esc(m.pedido_ref || '-')}</td><td>${esc(m.observacao || '')}</td></tr>`).join('')}
      </tbody></table></div>` : '<div style="font-size:12px;color:var(--text-muted)">Nenhum movimento ainda.</div>'}
    `;
    document.getElementById('modalFooter').innerHTML = `<button class="btn btn-secondary" onclick="closeModal()">Fechar</button>`;
  };

  window.fidEnviarLink = async function (id) {
    const c = acharCartao(id); if (!c) return;
    const janela = window.open('', '_blank');
    const link = await linkCartao(c.codigo);
    if (!link) { janela && janela.close(); toast('Não consegui gerar o link agora'); return; }
    const primeiro = (c.nome || '').trim().split(/\s+/)[0];
    const msg = `Oi, ${primeiro}! Seu cartão do Ritual de Recompensas da Mundana tá pronto. É só tocar no link pra salvar na sua Carteira do Google:\n\n${link}\n\nA cada compra você ganha 1 carimbo e, com 5, o mimo é seu.`;
    const url = `https://wa.me/${c.whatsapp}?text=${encodeURIComponent(msg)}`;
    if (janela) janela.location = url; else window.open(url, '_blank');
  };
  window.fidCopiarLink = async function (id) {
    const c = acharCartao(id); if (!c) return;
    const link = await linkCartao(c.codigo);
    if (!link) { toast('Não consegui gerar o link agora'); return; }
    navigator.clipboard.writeText(link).then(() => toast('Link copiado')).catch(() => toast('Erro ao copiar'));
  };

  window.fidEditar = function (id) {
    const c = acharCartao(id); if (!c) return;
    openModal('Editar cartão', `
      <div class="form-group"><label class="form-label">Nome</label><input class="form-input" id="fidNome" value="${esc(c.nome)}"></div>
      <div class="form-row form-row-2">
        <div class="form-group"><label class="form-label">WhatsApp</label><input class="form-input" id="fidZap" value="${esc(c.whatsapp)}"></div>
        <div class="form-group"><label class="form-label">E-mail</label><input class="form-input" id="fidMail" value="${esc(c.email || '')}"></div>
      </div>
      <div id="fidErro" style="color:var(--rosa-antigo);font-size:12px;min-height:16px"></div>
    `, `<button class="btn btn-secondary" onclick="fidDetalhe('${id}')">Voltar</button><button class="btn btn-primary" id="fidBtnOk" onclick="fidSalvarEdicao('${id}')">Salvar</button>`);
  };
  window.fidSalvarEdicao = async function (id) {
    const erro = document.getElementById('fidErro');
    const nome = document.getElementById('fidNome').value.trim();
    let zap = document.getElementById('fidZap').value.replace(/\D/g, '');
    if (zap.length === 10 || zap.length === 11) zap = '55' + zap;
    if (!nome) { erro.textContent = 'Preencha o nome'; return; }
    if (zap.length < 12 || zap.length > 13) { erro.textContent = 'WhatsApp inválido'; return; }
    try {
      await rest(`fidelidade_cartoes?id=eq.${id}`, { method: 'PATCH', body: { nome, whatsapp: zap, email: document.getElementById('fidMail').value.trim().toLowerCase() || null, updated_at: new Date().toISOString() } });
      await funcao({ acao: 'sincronizar', cartao_id: id });
      toast('Dados atualizados'); await rFidelidade(); fidDetalhe(id);
    } catch (e) {
      if (e.message === 'SEM_LOGIN') { closeModal(); tratarErro(e); return; }
      erro.textContent = /duplicate|unique/i.test(e.message) ? 'Já existe outro cartão com esse WhatsApp' : e.message;
    }
  };

  window.fidCancelar = async function (id) {
    if (!confirm('Cancelar este cartão? Ele deixa de receber carimbos.')) return;
    try {
      await rest(`fidelidade_cartoes?id=eq.${id}`, { method: 'PATCH', body: { status: 'cancelado', updated_at: new Date().toISOString() } });
      await funcao({ acao: 'sincronizar', cartao_id: id });
      closeModal(); toast('Cartão cancelado'); rFidelidade();
    } catch (e) { tratarErro(e); }
  };

  window.fidExportar = function () {
    const linhas = [['Nome', 'WhatsApp', 'E-mail', 'Código', 'Carimbos', 'Validade', 'Status', 'Mimos resgatados', 'Origem', 'Criado em']];
    cartoes.forEach(c => {
      const e = estado(c);
      linhas.push([c.nome, c.whatsapp, c.email || '', (c.codigo || '').slice(0, 6).toUpperCase(), e.carimbos, e.validade ? fmtData(e.validade) : '', c.status, c.total_resgates || 0, c.origem, fmtData(c.created_at)]);
    });
    const csv = linhas.map(l => l.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `fidelidade-mundana-${localDateStr()}.csv`; a.click();
  };

  window.rFidelidade = rFidelidade;
  renderNav();
  if (S.page === 'fidelidade') render();
})();