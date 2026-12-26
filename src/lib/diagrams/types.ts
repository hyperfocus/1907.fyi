/** Shared contracts for educational diagrams. Editorial wording lives in the registry. */

export type DiagramTone = 'navy' | 'pine' | 'harbor' | 'amber' | 'neutral';

export type DiagramPlacement = 'lead' | 'after-schedule' | 'after-body';

export interface DiagramSource {
  text: string;
  href?: string;
}

export interface DiagramLink {
  href: string;
  label: string;
}

export interface DiagramNodeData {
  id: string;
  title: string;
  description?: string;
  tone?: DiagramTone;
  href?: string;
  highlight?: boolean;
  items?: string[];
  note?: string;
}

export interface DiagramConnectorData {
  id: string;
  /** Visible relationship text. Omit when an arrow and numbered sequence already show the order. */
  label?: string;
  /** Accessible name when the connector has no visible label. */
  srLabel?: string;
  direction?: 'down' | 'up' | 'across';
}

export interface SequentialStepData extends DiagramNodeData {
  step: number;
  nextLabel?: string;
}

export interface DiagramBranchData {
  id: string;
  label: string;
  tone: DiagramTone;
  node: DiagramNodeData;
  outcome: string;
}

export interface DiagramDefinition {
  id: string;
  title: string;
  caption: string;
  sources: DiagramSource[];
  qualification?: string;
  related?: DiagramLink[];
  alt: string;
  explanation: string[];
}

export interface ArticleDiagramBinding {
  slug: string;
  diagramId: string;
  placement: DiagramPlacement;
  heading: string;
}
