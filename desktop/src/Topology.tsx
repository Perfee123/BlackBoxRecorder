import {
  ReactFlow,
  Position,
  Handle,
  Background,
  type NodeProps,
  type Node,
  type Edge,
} from "@xyflow/react";
import { Bot, Server, Workflow, Wrench } from "lucide-react";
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
      position: { x: x * 216, y },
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
      (i - (Math.min(6, clients.length) - 1) / 2) * 72,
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
      (i - (Math.min(6, tools.length) - 1) / 2) * 72,
    );
    edge("server", "t" + i, active.includes(t));
  });
  return (
    <div className="network" style={{ height: Math.max(146, count * 64 + 28) }}>
      <ReactFlow<Entity>
        nodeTypes={types}
        key={JSON.stringify([server, clients, tools, linked])}
        nodes={nodes}
        edges={edges}
        fitView
        fitViewOptions={{ padding: 0.13, maxZoom: 1.1 }}
        nodesConnectable={false}
        nodesDraggable={false}
        elementsSelectable={false}
        panOnDrag={false}
        zoomOnPinch={false}
        zoomOnDoubleClick={false}
        zoomOnScroll={false}
      >
        <Background color="var(--line)" gap={17} size={1.25} />
      </ReactFlow>
    </div>
  );
}
