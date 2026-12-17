import { redirect } from "next/navigation";
import { estaLogado } from "@/lib/auth";
import TemaToggle from "@/components/TemaToggle";
import Copiar from "@/components/Copiar";

export const dynamic = "force-dynamic";

const PARAMS =
  "utm_source=FB&utm_campaign={{campaign.name}}|{{campaign.id}}&utm_medium={{adset.name}}|{{adset.id}}&utm_content={{ad.name}}|{{ad.id}}&utm_term={{placement}}";

export default async function Utm() {
  if (!(await estaLogado())) redirect("/entrar");
  const webhook = `${process.env.VERCEL_PROJECT_PRODUCTION_URL ? "https://" + process.env.VERCEL_PROJECT_PRODUCTION_URL : "https://SEU-PROJETO.vercel.app"}/api/venda`;

  return (
    <>
      <header className="topbar"><h1>Parâmetros UTM</h1><TemaToggle mobile /></header>

      <section className="box">
        <h2>Meta Ads</h2>
        <p className="texto">
          Cole no campo <b>Parâmetros de URL</b> de cada anúncio (Gerenciador de Anúncios → anúncio → Destino → Parâmetros de URL).
          A própria Meta troca os códigos entre chaves pelo nome e ID da campanha, do conjunto e do anúncio — é o mesmo padrão da Utmify.
        </p>
        <div className="codigo">
          <code>{PARAMS}</code>
          <Copiar texto={PARAMS} />
        </div>
        <ul className="dicas">
          <li><b>Dica:</b> configure em um anúncio e duplique — o campo vai junto. Não precisa mexer quando trocar o nome da campanha.</li>
          <li>Os IDs depois do <code>|</code> são o que liga cada venda ao gasto do anúncio na aba Campanhas.</li>
          <li>Sua landing já repassa essas UTMs para o checkout da Wiapy, que as devolve no webhook.</li>
        </ul>
      </section>

      <section className="box">
        <h2>Como fica o mapeamento</h2>
        <table>
          <thead><tr><th>Parâmetro</th><th className="l">Recebe</th><th className="l">Aparece no painel como</th></tr></thead>
          <tbody>
            <tr><td className="nome"><code>utm_source</code></td><td className="nome">FB</td><td className="nome">Origem</td></tr>
            <tr><td className="nome"><code>utm_campaign</code></td><td className="nome">Nome da campanha|ID</td><td className="nome">Campanha</td></tr>
            <tr><td className="nome"><code>utm_medium</code></td><td className="nome">Nome do conjunto|ID</td><td className="nome">Conjunto</td></tr>
            <tr><td className="nome"><code>utm_content</code></td><td className="nome">Nome do anúncio|ID</td><td className="nome">Anúncio</td></tr>
            <tr><td className="nome"><code>utm_term</code></td><td className="nome">Posicionamento (Instagram_Feed, Facebook_Stories…)</td><td className="nome">Posicionamento</td></tr>
          </tbody>
        </table>
      </section>

      <section className="box">
        <h2>Controle de campanhas</h2>
        <p className="texto">
          Para ligar/pausar e mudar orçamento direto pela aba Campanhas, o token da Meta precisa da permissão
          <b> ads_management</b> e o usuário do sistema Kamify precisa de acesso <b>total</b> à conta de anúncios:
        </p>
        <ol className="dicas">
          <li>Configurações do negócio → Usuários do sistema → <b>Kamify</b> → na conta de anúncios, clique em <b>Gerenciar</b> e ative <b>Gerenciar campanhas</b>.</li>
          <li>Clique em <b>Gerar token</b> → app <b>Kamify</b> → validade <b>Nunca</b> → marque <b>ads_read</b> e <b>ads_management</b>.</li>
          <li>Cole no <code>META_ADS_TOKEN</code> da Vercel e faça Redeploy.</li>
        </ol>
        <p className="texto">Toda alteração pede confirmação, e aumentos acima de 5x de uma vez são bloqueados por segurança.</p>
      </section>

      <section className="box">
        <h2>Webhook da Wiapy</h2>
        <p className="texto">Wiapy → Integrações → Webhook. Use a URL abaixo e o mesmo token da variável <code>WIAPY_TOKEN</code>. Marque todos os eventos.</p>
        <div className="codigo">
          <code>{webhook}</code>
          <Copiar texto={webhook} />
        </div>
      </section>

      <section className="box">
        <h2>Webhook da Wiven</h2>
        <p className="texto">
          Wiven → Integrações → Webhooks → novo webhook com a URL abaixo e todos os eventos. Depois copie o valor da
          coluna <b>Token</b> para a variável <code>WIVEN_WEBHOOK_TOKEN</code> na Vercel e faça o redeploy.
          {process.env.WIVEN_WEBHOOK_TOKEN ? " (token configurado)" : " (token ainda não configurado)"}
        </p>
        <div className="codigo">
          <code>{webhook}/wiven</code>
          <Copiar texto={`${webhook}/wiven`} />
        </div>
      </section>

      <form action="/api/logout" method="post" className="sair-mobile">
        <button className="chip">Sair da conta</button>
      </form>
    </>
  );
}
