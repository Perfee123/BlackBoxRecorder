import { useState } from "react";
import {
  ReactFlow,
  Position,
  Handle,
  Background,
  Controls,
  type NodeProps,
  type Node,
  type Edge,
} from "@xyflow/react";
import { Bot, Server, Workflow, Wrench, Maximize2 } from "lucide-react";
import { Button, Modal } from "./ui";
import "@xyflow/react/dist/style.css";

type Kind = "client" | "server" | "gateway" | "tool";
type Entity = Node<{ name: string; kind: Kind; status: string }, "entity">;

function EntityNode({ data: { name, kind, status } }: NodeProps<Entity>) {
  const I = { client: Bot, server: Server, gateway: Workflow, tool: Wrench }[
    kind
  ];
  return (
    <div className={"entity " + kind} title={name + " · " + status}>
      {kind !== "client" && <Handle type="target" position={Position.Left} />}
      <I />
      <div className="min-w-0">
        <strong className="block truncate">{name}</strong>
        <small className="block truncate">{status}</small>
      </div>
      {kind !== "tool" && <Handle type="source" position={Position.Right} />}
    </div>
  );
}

const types = { entity: EntityNode };

export default function Topology({
  server,
  clients,
  tools,
  linked,
  active,
  transport,
  listener,
}: {
  server: string;
  clients: string[];
  tools: string[];
  linked: boolean;
  active: string[];
  transport: string;
  listener: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [selectedNode, setSelectedNode] = useState<{
    name: string;
    kind: Kind;
    status: string;
  } | null>(null);

  const nodes: Entity[] = [],
    edges: Edge[] = [];
  function node(
    id: string,
    kind: Kind,
    name: string,
    status: string,
    x: number,
    y = 0,
  ) {
    nodes.push({
      type: "entity",
      id,
      position: { x: x * 224, y },
      data: { name, status, kind },
    });
  }
  function edge(source: string, target: string, animated = false) {
    edges.push({
      id: source + "-" + target,
      source,
      target,
      animated,
      type: "smoothstep",
      style: {
        stroke: animated ? "var(--orange)" : "var(--line-strong)",
        strokeWidth: 1.5,
      },
    });
  }
  const count = Math.max(
    1,
    Math.min(6, Math.max(clients.length, tools.length)),
  );
  node("server", "server", server, transport + " · registered", 2);
  if (linked) {
    node(
      "gateway",
      "gateway",
      "BBR gateway",
      listener ? "Listening" : active.length ? "In flight" : "Recorded route",
      1,
    );
    edge("gateway", "server", active.length > 0);
  }
  clients.slice(0, 6).forEach((c, i) => {
    node(
      "c" + i,
      "client",
      c,
      "Reported client",
      0,
      (i - (Math.min(6, clients.length) - 1) / 2) * 76,
    );
    edge("c" + i, "gateway");
  });
  tools.slice(0, 6).forEach((t, i) => {
    node(
      "t" + i,
      "tool",
      t,
      active.includes(t) ? "In flight" : "MCP tool",
      3,
      (i - (Math.min(6, tools.length) - 1) / 2) * 76,
    );
    edge("server", "t" + i, active.includes(t));
  });

  const graph = (interactive: boolean) => (
    <ReactFlow<Entity>
      nodeTypes={types}
      key={JSON.stringify([server, clients, tools, linked, interactive])}
      nodes={nodes}
      edges={edges}
      fitView
      fitViewOptions={{ padding: 0.16, maxZoom: 1.1 }}
      nodesConnectable={false}
      nodesDraggable={false}
      elementsSelectable={interactive}
      panOnDrag={interactive}
      zoomOnPinch={interactive}
      zoomOnDoubleClick={interactive}
      zoomOnScroll={interactive}
      onNodeClick={(_, n) => setSelectedNode(n.data)}
    >
      <Background color="var(--line)" gap={17} size={1.25} />
      {interactive && <Controls showInteractive={false} />}
    </ReactFlow>
  );

  return (
    <div>
      <div className="bar mb-2">
        <small className="grow muted">
          Observed topology · Dashed motion indicates pending calls only.
        </small>
        <Button className="sm" variant="ghost" onClick={() => setExpanded(true)}>
          <Maximize2 />
          Expand graph
        </Button>
      </div>
      <div
        className="network"
        style={{ height: Math.max(160, count * 64 + 30) }}
      >
        {graph(false)}
      </div>
      {expanded && (
        <Modal
          xl
          title={`MCP topology · ${server}`}
          close={() => setExpanded(false)}
        >
          <div className="networkExpanded">{graph(true)}</div>
          {selectedNode && (
            <div className="infoNote mt-3">
              <strong className="capitalize">{selectedNode.kind}:</strong>
              <code className="mono">{selectedNode.name}</code>
              <span>· {selectedNode.status}</span>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
