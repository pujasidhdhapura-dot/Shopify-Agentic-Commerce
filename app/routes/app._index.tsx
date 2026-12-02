import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { ChatPanel } from "../components/ChatPanel";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return null;
};

export default function Index() {
  return (
    <s-page heading="Agentic Commerce Agent">
      <s-section heading="Agent chat (staff test panel)">
        <s-paragraph>
          Test the shopping agent here. It searches this store&apos;s catalog,
          answers store questions and builds a cart through the store&apos;s UCP
          endpoint. Checkout collects the shipping details, shows the
          store&apos;s totals for review and then opens the store&apos;s own
          checkout to pay. Shoppers use the same agent through the storefront
          chat bubble: enable it in the theme editor under App embeds.
        </s-paragraph>
        <ChatPanel />
      </s-section>

      <s-section slot="aside" heading="Phase status">
        <s-unordered-list>
          <s-list-item>Phase 1: foundation — done</s-list-item>
          <s-list-item>
            Phase 2: AI catalog search + storefront chat — done
          </s-list-item>
          <s-list-item>
            Phase 3: cart + checkout link hand-off — done
          </s-list-item>
          <s-list-item>
            Phase 4: checkout step (details, shipping, discount, review) — done
          </s-list-item>
          <s-list-item>Phase 5: order tracking — not started</s-list-item>
        </s-unordered-list>
      </s-section>

      <s-section slot="aside" heading="Docs">
        <s-paragraph>
          See <code>README.md</code>, <code>docs/architecture.md</code> and{" "}
          <code>docs/ucp-setup.md</code> in the repository.
        </s-paragraph>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
