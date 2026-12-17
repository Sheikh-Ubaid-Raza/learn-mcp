import { useStockroomApp } from "./shared/app";
import { OrderFormView } from "./shared/order-form-view";
import { mount } from "./shared/mount";
import { Loading, Notice, Shell } from "./shared/ui";

/**
 * Standalone order form. The form itself lives in the shared library as
 * OrderFormView so a composed dashboard can render the same form inside its
 * `form` block without opening a second MCP Apps connection.
 */
function OrderForm() {
  const { app, isConnected, error } = useStockroomApp("StockroomOrderForm", {});

  if (error) {
    return (
      <Shell>
        <Notice kind="error">Could not connect to the chat host: {error.message}</Notice>
      </Shell>
    );
  }
  if (!isConnected || !app) {
    return <Loading />;
  }
  return <OrderFormView client={app} />;
}

mount(<OrderForm />);
