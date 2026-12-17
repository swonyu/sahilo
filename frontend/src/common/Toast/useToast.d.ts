type ToastOptions = {
    type: string,
    title: string,
    message?: string,
    timeout: number,
};

declare const useToast: () => {
    show: (options: ToastOptions) => number | null,
    remove: (id: number) => void,
};

export = useToast;
