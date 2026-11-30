# Business Growth Module

This folder keeps the Business Growth frontend together for reuse in another project. The current app no longer imports these pages or exposes their routes in the sidebar, dashboard, or router.

The module remains in this repository. Its imports use `../src` (or `../../src` from nested folders) for shared UI, data, and utility files from the current app. When copying this folder to another project, bring over or replace the shared dependencies it imports: `src/components/Common`, `src/constants/{googleProfileData,marketingStudioData,whatsappMarketingData}`, `src/constants/marketingStudio`, `src/pages/Items/AddItem`, `src/services` (including `marketingStudio`), and `src/utils/barcode`. Install the packages used by the module, including `konva`, `react-konva`, and `qrcode`.

The backend endpoints and supporting services remain in their existing locations so they can be reused with this module later.
