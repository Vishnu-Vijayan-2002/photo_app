/**
 * TetherFlow Central Error Bus
 * Unified error telemetry, reporting, and observation service.
 * Eliminates silent catch blocks and provides visibility into background errors.
 */

export interface AppError {
  id: string;
  code: string;
  message: string;
  recoverable: boolean;
  timestamp: number;
}

export type ErrorListener = (error: AppError) => void;

export class ErrorBus {
  private static instance: ErrorBus;
  private listeners: Set<ErrorListener> = new Set();
  private recentErrors: AppError[] = [];
  private static readonly MAX_RECENT = 50;

  public static getInstance(): ErrorBus {
    if (!ErrorBus.instance) {
      ErrorBus.instance = new ErrorBus();
    }
    return ErrorBus.instance;
  }

  public report(code: string, message: string, recoverable: boolean = true): AppError {
    const error: AppError = {
      id: `err_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      code,
      message,
      recoverable,
      timestamp: Date.now(),
    };

    this.recentErrors.unshift(error);
    if (this.recentErrors.length > ErrorBus.MAX_RECENT) {
      this.recentErrors.pop();
    }

    this.notify(error);
    return error;
  }

  public subscribe(listener: ErrorListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public getRecent(): AppError[] {
    return [...this.recentErrors];
  }

  public clear(): void {
    this.recentErrors = [];
  }

  private notify(error: AppError): void {
    this.listeners.forEach((listener) => {
      try {
        listener(error);
      } catch (err) {
        console.error('Error in ErrorBus listener:', err);
      }
    });
  }
}

export const errorBus = ErrorBus.getInstance();
