export type Receipt={id:string;kind:string;state:string;updatedAt:string;report?:string|null;maintenanceSession?:string|null;owner?:string};
export function createReceiptReader(root:string,host:string):()=>Promise<Receipt[]>;
export function recentReceipts(root:string):Promise<Receipt[]>;
