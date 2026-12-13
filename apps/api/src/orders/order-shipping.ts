import { stateSchema, type AdminOrderShippingDto, type OrderShippingDto } from '@otilc/shared';
import type { orders } from '../db/schema';
import type { OrderShippingSnapshot } from '../shipping/shipping.service';

type OrderRow = typeof orders.$inferSelect;

/** Colunas de frete do pedido a partir da opção conferida na cotação. */
export function orderShippingColumns(shipping: OrderShippingSnapshot) {
  const address = shipping.address;
  return {
    shippingMethod: shipping.method,
    shippingService: shipping.serviceName,
    shippingCarrier: shipping.carrierName,
    shippingDays: shipping.deliveryDays,
    shippingPickupAddress: shipping.pickupAddress,
    shipCep: address?.cep ?? null,
    shipStreet: address?.street ?? null,
    shipNumber: address?.number ?? null,
    shipComplement: address?.complement || null,
    shipDistrict: address?.district ?? null,
    shipCity: address?.city ?? null,
    shipState: address?.state ?? null,
  };
}

/** Frete do pedido como a loja mostra, sem endereço de entrega. `null` em pedido antigo. */
export function toOrderShippingDto(order: OrderRow): OrderShippingDto | null {
  if (!order.shippingMethod || !order.shippingService || order.shippingDays === null) return null;
  return {
    method: order.shippingMethod,
    serviceName: order.shippingService,
    carrierName: order.shippingCarrier,
    deliveryDays: order.shippingDays,
    pickupAddress: order.shippingMethod === 'pickup' ? order.shippingPickupAddress : null,
  };
}

/** Frete do pedido no painel, com o endereço de entrega (`null` na retirada). */
export function toAdminOrderShippingDto(order: OrderRow): AdminOrderShippingDto | null {
  const base = toOrderShippingDto(order);
  if (!base) return null;
  const { shipCep, shipStreet, shipNumber, shipComplement, shipDistrict, shipCity, shipState } =
    order;
  const state = stateSchema.safeParse(shipState);
  const address =
    shipCep && shipStreet && shipNumber && shipDistrict && shipCity && state.success
      ? {
          cep: shipCep,
          street: shipStreet,
          number: shipNumber,
          complement: shipComplement,
          district: shipDistrict,
          city: shipCity,
          state: state.data,
        }
      : null;
  return { ...base, address };
}
