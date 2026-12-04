import { fileURLToPath } from "node:url";
import { Project, SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

// Requirement 1.8: Ports are typed only with Contracts_Package types and
// TypeScript built-ins. The source of ports.ts may therefore import nothing but
// types from @fiscalbridge/financial-contracts.
describe("ports.ts dependencies (Requirement 1.8)", () => {
  const project = new Project({ skipAddingFilesFromTsConfig: true, skipFileDependencyResolution: true });
  const source = project.addSourceFileAtPath(fileURLToPath(new URL("./ports.ts", import.meta.url)));

  it("imports only types, only from financial-contracts", () => {
    const imports = source.getImportDeclarations().map((declaration) => ({
      module: declaration.getModuleSpecifierValue(),
      typeOnly:
        declaration.isTypeOnly() || declaration.getNamedImports().every((named) => named.isTypeOnly()),
    }));
    expect(imports).toEqual([{ module: "@fiscalbridge/financial-contracts", typeOnly: true }]);
  });

  it("has no export-from, dynamic import or import() type references", () => {
    expect(source.getExportDeclarations()).toHaveLength(0);
    expect(source.getDescendantsOfKind(SyntaxKind.ImportType)).toHaveLength(0);
    const dynamicImports = source
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .filter((call) => call.getExpression().getKind() === SyntaxKind.ImportKeyword);
    expect(dynamicImports).toHaveLength(0);
  });
});
