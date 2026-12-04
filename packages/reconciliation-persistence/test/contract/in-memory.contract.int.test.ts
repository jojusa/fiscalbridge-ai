// Runs the shared persistence adapter contract suite against the In_Memory_Adapter
// (Requirements 15.2, 15.3, 16.3, 14.2). The P1 PostgreSQL_Adapter registers the
// same suite from its own integration test (Requirement 20.1).
import { createInMemoryAdapter } from "../../src/index.js";
import { definePersistenceContractSuite } from "./persistence-contract.js";

definePersistenceContractSuite("In_Memory_Adapter", ({ limits }) =>
  Promise.resolve({ ports: createInMemoryAdapter(limits === undefined ? {} : { limits }) }),
);
