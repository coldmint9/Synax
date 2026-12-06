








export interface FlowMergeChangesInput {
  
  sessionId: string;
  
  projectId: string;
  
  paths: string[];
}

export interface FlowMergeChangesResult {
  
  commit?: string;
  
  merged: boolean;
}





export class FlowMergeRefusal extends Error {
  constructor(message: string, readonly code: "VALIDATION" | "UNAVAILABLE") {
    super(message);
    this.name = "FlowMergeRefusal";
  }
}

export interface FlowMergePort {
  
  mergeSessionChanges(input: FlowMergeChangesInput): Promise<FlowMergeChangesResult>;
}
