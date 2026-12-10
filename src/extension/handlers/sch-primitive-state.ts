/** Read public SDK state without relying on enumerable native-object fields. */
export function readComponentIdentity(component: any): { uniqueId?: string; primitiveId?: string } {
	return {
		uniqueId: typeof component?.getState_UniqueId === 'function'
			? component.getState_UniqueId() : component?.uniqueId,
		primitiveId: typeof component?.getState_PrimitiveId === 'function'
			? component.getState_PrimitiveId() : component?.primitiveId,
	};
}

export function readPinIdentity(pin: any): { pinNumber?: string; pinName: string } {
	const number = typeof pin?.getState_PinNumber === 'function' ? pin.getState_PinNumber() : pin?.pinNumber;
	const name = typeof pin?.getState_PinName === 'function' ? pin.getState_PinName() : pin?.pinName;
	return { pinNumber: number == null ? undefined : String(number), pinName: name == null ? '' : String(name) };
}
