import { getInventoryItems } from "./itemsStorage.js";
import { getParties } from "./partiesStorage.js";
import { getSaleInvoices } from "./salesStorage.js";
import { getPurchaseBills } from "./purchaseBillsStorage.js";
import { itemsDb, partiesDb, transactionsDb, partitionTransactionsByStore } from "./databaseRepository.js";
import { isDatabaseMode } from "./dataStorageConfig.js";

function readRecords(name, read) {
  let records;
  try { records = read(); }
  catch (error) { throw new Error(`${name} local data could not be read: ${error.message || "invalid stored data"}`, { cause: error }); }
  if (!Array.isArray(records)) throw new Error(`${name} local data is malformed; expected a list of records.`);
  return records;
}

// Database mode is fail-closed: caches are never used to claim a verified result.
export const dataVerificationRepository = {
  async getSnapshot() {
    if (!isDatabaseMode()) {
      return {
        items: readRecords("Items", getInventoryItems),
        parties: readRecords("Parties", getParties),
        salesInvoices: readRecords("Sales", getSaleInvoices),
        purchaseBills: readRecords("Purchases", getPurchaseBills),
      };
    }
    const [items, parties, allTransactions] = await Promise.all([
      itemsDb.listAll({ throwOnError: true }),
      partiesDb.listAll({ throwOnError: true }),
      transactionsDb.listAll({ throwOnError: true }),
    ]);
    const transactions = partitionTransactionsByStore(allTransactions);
    return { items, parties, salesInvoices: transactions.sales, purchaseBills: transactions.purchases };
  },
  async getItems() {
    return isDatabaseMode() ? itemsDb.listAll({ throwOnError: true }) : readRecords("Items", getInventoryItems);
  },
  async getParties() {
    return isDatabaseMode() ? partiesDb.listAll({ throwOnError: true }) : readRecords("Parties", getParties);
  },
  async getSales() {
    if (!isDatabaseMode()) return readRecords("Sales", getSaleInvoices);
    return partitionTransactionsByStore(await transactionsDb.listAll({ throwOnError: true })).sales;
  },
  async getPurchases() {
    if (!isDatabaseMode()) return readRecords("Purchases", getPurchaseBills);
    return partitionTransactionsByStore(await transactionsDb.listAll({ throwOnError: true })).purchases;
  },
};
