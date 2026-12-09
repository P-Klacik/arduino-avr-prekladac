#ifndef UART_ARDUINO_H
#define UART_ARDUINO_H

#include <stdint.h>

void uart_init(uint32_t baud);          // ~ Serial.begin(baud)
void uart_send(uint8_t data);           // ~ Serial.write(znak)
uint8_t uart_receive(void);             // ~ Serial.read() (čaká, kým príde znak)
void uart_send_string(const char *text); // ~ Serial.print("text")

#endif
