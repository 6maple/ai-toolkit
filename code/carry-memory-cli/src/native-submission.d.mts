export type NativeImage={type:'image';data:string;mimeType:string};
export type NativeSubmissionStatus={id:string;state:'pending'|'running'|'failed'|'completed'|'rejected';report?:string|null;maintenanceSession?:string|null;updatedAt?:string};
export function nativeSubmissionId(sourceKey:string):string;
export function sameNativeSource(a:unknown,b:unknown):boolean;
export function nativeSourceDigest(record:unknown):string;
export function matchesNativeReceipt(receipt:unknown,record:unknown):boolean;
export function nativeSubmissionStatus(root:string,sourceKey:string):NativeSubmissionStatus|undefined;
export function submitNativeMemory(root:string,input:{host:'dsh'|'pi';sourceKey:string;cwd:string;text:string;material:string;kind?:"explicit"|"note";originalText?:string;images?:NativeImage[];evidence?:{seq:number;text:string}[]}):Promise<NativeSubmissionStatus>;
