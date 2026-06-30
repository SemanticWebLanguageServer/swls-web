import {
  basicSetup,
  createSwlsClient,
  swls,
  swlsKeymap,
  turtle,
} from "swls-codemirror";
import { EditorView } from "@codemirror/view";

import semwebUrl from "./ontologies/semweb.ttl?url";
import kgcOntology from "./ontologies/kgc-ontology.ttl?url";
import { EditorState } from "@codemirror/state";

const runClient = async () => {
  // Language client configuration: forwarded to the server as
  // `initialize.initializationOptions`.
  const client = createSwlsClient(undefined, {
    ontologies: [
      new URL(semwebUrl, window.location.origin).toString(),
      new URL(kgcOntology, window.location.origin).toString(),
    ],
    shapes: [
      // new URL(kgcShapes, window.location.origin).toString(),
      "https://raw.githubusercontent.com/kg-construct/rml-resources/refs/heads/main/shapes.ttl",
    ],
  });

  await client.initializing;

  const code = `@prefix rml: <http://w3id.org/rml/> .
# @prefix rml2: 			<http://semweb.mmlab.be/ns/rml#> .
`;
  const uri = "inmemory://app/model.ttl";

  const state = EditorState.create({
    doc: code,
    extensions: [swls(client, uri, turtle), basicSetup(), swlsKeymap()],
  });

  return new EditorView({
    state,
    parent: document.getElementById("editor")!,
  });
};

runClient();
