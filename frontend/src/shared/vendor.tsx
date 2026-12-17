// Seller contact from the repo-root vendor.json (placeholders until the first sale), shown in About boxes.
import vendor from "../../../vendor.json";
import { t } from "./i18n";

export { vendor };

export function Vendor() {
  return (
    <div className="small">
      {t("about.seller")} <b>{vendor.name}</b> · {vendor.website} · {vendor.email} · {vendor.phone}
    </div>
  );
}
