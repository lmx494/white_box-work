export interface DoctorCheckItem {
    name: string;
    status: 'PASS' | 'WARN' | 'FAIL';
    detail: string;
}
export interface DoctorReport {
    overall: 'PASS' | 'WARN' | 'FAIL';
    checks: DoctorCheckItem[];
}
/**
 * P9: Environment & installation diagnostics (`whitebox doctor`).
 */
export declare function runDoctor(options: {
    workspaceRoot: string;
    packageRoot: string;
    homeDir?: string;
    checkNetwork?: boolean;
}): Promise<DoctorReport>;
