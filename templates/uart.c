/*
 * uart.c - jednoduchá knižnica pre sériovú linku (USART0) ATmega328P
 * Arduino ekvivalent: Serial.begin(), Serial.write(), Serial.read(), Serial.print()
 */
#ifndef F_CPU
#define F_CPU 16000000UL // Frekvencia procesora 16 MHz (PlatformIO ju zvyčajne definuje sám)
#endif

#include <avr/io.h>
#include "uart_arduino.h"

void uart_init(uint32_t baud) {
    uint16_t ubrr = (F_CPU / (16UL * baud)) - 1UL; // Výpočet hodnoty UBRR pre nastavenie rýchlosti prenosu

    UCSR0A = 0; // Vymazanie registra UCSR0A (normálna rýchlosť, bez U2X0)

    UBRR0H = (uint8_t)(ubrr >> 8); // Nastavenie hornej časti UBRR
    UBRR0L = (uint8_t)ubrr;        // Nastavenie dolnej časti UBRR

    UCSR0B = (1 << RXEN0) | (1 << TXEN0);   // Povolenie prijímača a vysielača
    UCSR0C = (1 << UCSZ01) | (1 << UCSZ00); // Formát rámca: 8 dátových bitov, bez parity, 1 stop bit
}

uint8_t uart_receive(void) {
    while (!(UCSR0A & (1 << RXC0))); // Čakanie, kým sa prijmú dáta
    return UDR0;                     // Vrátenie prijatých dát
}

void uart_send(uint8_t data) {
    while (!(UCSR0A & (1 << UDRE0))); // Čakanie, kým sa uvoľní vysielací buffer
    UDR0 = data;                      // Odoslanie dát
}

void uart_send_string(const char *text) {
    while (*text != '\0') {
        uart_send(*text++); // Odoslanie každého znaku v reťazci
    }
}
