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
      <s-section heading="Agent chat (Phase 1 placeholder)">
        <s-paragraph>
          The chat is wired to <code>/api/chat</code>, which validates input and
          returns a placeholder reply. Catalog search, cart, checkout, and order
          tracking are added in later phases.
        </s-paragraph>
        <ChatPanel />
      </s-section>

      <s-section slot="aside" heading="Phase status">
        <s-unordered-list>
          <s-list-item>Phase 1: foundation — done</s-list-item>
          <s-list-item>Phase 2: catalog discovery — not started</s-list-item>
          <s-list-item>Phase 3: cart — not started</s-list-item>
          <s-list-item>Phase 4: checkout handoff — not started</s-list-item>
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
