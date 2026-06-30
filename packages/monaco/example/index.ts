import {
  addEditor,
  setupLsp,
  setupVscodeApi,
  jsonLdExtension,
  sparqlLdExtension,
  turtleExtension,
} from "swls-monaco";

import semwebUrl from "./ontologies/semweb.ttl?url";
import kgcOntology from "./ontologies/kgc-ontology.ttl?url";
import kgcShapes from "./ontologies/kgc-shapes.ttl?url";

const runClient = async () => {
  await setupVscodeApi();

  const code = `@prefix rml: <http://w3id.org/rml/> .
  # @prefix rml2: 			<http://semweb.mmlab.be/ns/rml#> .
`;
  const codeUri = "inmemory://app/model.ttl";

  const e = await addEditor(
    codeUri,
    code,
    turtleExtension,
    document.getElementById("monaco-editor-root")!,
  );

  // Language client configuration
  const thing = await setupLsp(
    {
      format: {
        turtle: false,
      },
      ontologies: [
        new URL(semwebUrl, window.location.origin).toString(),
        new URL(kgcOntology, window.location.origin).toString(),
      ],
      shapes: [
        // new URL(kgcShapes, window.location.origin).toString(),
        "https://raw.githubusercontent.com/kg-construct/rml-resources/refs/heads/main/shapes.ttl",
      ],
    },
    turtleExtension.id,
    sparqlLdExtension.id,
    jsonLdExtension.id,
  );

  e.getEditor()?.onDidChangeModelContent((e) => {
    setTimeout(async () => {
      console.log("Sending save request");
      await thing
        .getLanguageClient()!
        .sendNotification("textDocument/didSave", {
          textDocument: {
            uri: "inmemory://app/model.ttl",
          },
        });
      console.log("Sent save request");
    }, 100);
  });

  thing.getLanguageClient()!.onRequest("custom/readFile", (a, b, c) => {
    // You can return generated files here
    console.log("read", a, b, c);
    throw "nah";
  });
};

runClient();
